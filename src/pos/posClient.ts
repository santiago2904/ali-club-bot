import { docToObject, toFirestore } from "./firestoreCodec";

/**
 * Client for the shop's point of sale, following its integration guide (Dec 2026):
 * read the menu, send an order to `pedidosWeb`, follow its state. Nothing else is allowed:
 * no employee accounts, no writes outside `pedidosWeb`, and only the cashier confirms an order.
 */
export interface PosConfig {
  apiKey: string;
  projectId: string;
  company: string;
  sede: string;
}

/** One session per conversation: only the session that created an order can read it back. */
export interface PosSession {
  idToken: string;
  refreshToken: string;
  uid: string;
  /** Epoch ms when the idToken stops working. */
  expiresAt: number;
}

export interface PosProduct {
  id: string;
  nombre: string;
  precio: number;
  categoria?: string;
  activo: boolean;
  opciones: string[];
  opcionesExcluidas: string[];
  /** Option groups that apply: the category's plus the product's own, minus the excluded ones. */
  grupos: string[];
}

/** An option group of the menu ("Salsas Alitas") with the exact names of its values. */
export interface PosOptionGroup {
  id: string;
  valores: { nombre: string; precio: number }[];
}

export interface PosMenu {
  products: PosProduct[];
  groups: PosOptionGroup[];
}

export interface PosOrderItem {
  id: string;
  nombre: string;
  cantidad: number;
  precioVisto: number;
  opciones: { grupo: string; opcion: string; cantidad: number; precio: number }[];
  nota?: string;
}

export interface PosOrderInput {
  documentId: string;
  codigo: string;
  cliente: { nombre: string; telefono: string; direccion: string; sector?: string; indicaciones?: string };
  nota?: string;
  pago: "efectivo" | "transferencia";
  /** Cash only: the bill the customer pays with. */
  pagaCon?: number;
  /** Delivery fee the customer saw; the point of sale adds it to the total. */
  domicilioVisto?: number;
  /** Products the customer saw, without the delivery fee. */
  totalVisto: number;
  items: PosOrderItem[];
}

/** `avance` appears once accepted: en_preparacion, listo, en_camino, entregado or anulado. It may skip steps. */
export type PosOrderState = {
  estado: "nuevo" | "qr" | "aceptado" | "rechazado" | string;
  turno?: number | string;
  mensaje?: string;
  avance?: string;
  total?: number;
  domicilio?: number;
};

type Fetch = typeof fetch;

export class PosError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// Renew a little early: the guide says after 50 of the token's 60 minutes.
const RENEW_MARGIN_MS = 10 * 60 * 1000;

/** Colombia has no daylight saving: UTC-5 all year. */
export const colombiaDate = (now: Date): string => new Date(now.getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);

/** "+57 300 123 4567" → "3001234567": the point of sale wants digits only, without the country code. */
export const posPhone = (phone: string): string => {
  const digits = phone.replace(/\D/g, "");
  return digits.length === 12 && digits.startsWith("57") ? digits.slice(2) : digits;
};

export class PosClient {
  constructor(private cfg: PosConfig, private http: Fetch = fetch, private now: () => Date = () => new Date()) {}

  private get base(): string {
    return `https://firestore.googleapis.com/v1/projects/${this.cfg.projectId}/databases/(default)/documents`;
  }

  async createSession(): Promise<PosSession> {
    const res = await this.http(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${this.cfg.apiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ returnSecureToken: true }),
    });
    if (!res.ok) throw new PosError(res.status, "Could not open a session with the point of sale");
    const j = (await res.json()) as { idToken: string; refreshToken: string; localId: string; expiresIn: string };
    return { idToken: j.idToken, refreshToken: j.refreshToken, uid: j.localId, expiresAt: this.now().getTime() + Number(j.expiresIn) * 1000 };
  }

  async refresh(session: PosSession): Promise<PosSession> {
    const res = await this.http(`https://securetoken.googleapis.com/v1/token?key=${this.cfg.apiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(session.refreshToken)}`,
    });
    if (!res.ok) throw new PosError(res.status, "Could not renew the point of sale session");
    const j = (await res.json()) as { id_token: string; refresh_token: string; expires_in: string };
    return { ...session, idToken: j.id_token, refreshToken: j.refresh_token, expiresAt: this.now().getTime() + Number(j.expires_in) * 1000 };
  }

  /** Runs a call with a fresh token; a 401 renews once and retries. Returns the session to store. */
  private async authed(session: PosSession, call: (token: string) => Promise<Response>): Promise<{ res: Response; session: PosSession }> {
    let s = session.expiresAt - this.now().getTime() < RENEW_MARGIN_MS ? await this.refresh(session) : session;
    let res = await call(s.idToken);
    if (res.status === 401) {
      s = await this.refresh(s);
      res = await call(s.idToken);
    }
    return { res, session: s };
  }

  private async listAll(session: PosSession, path: string): Promise<{ docs: any[]; session: PosSession }> {
    const docs: any[] = [];
    let s = session;
    let pageToken: string | undefined;
    do {
      const url = `${this.base}/${path}?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
      const out = await this.authed(s, (t) => this.http(url, { headers: { Authorization: `Bearer ${t}` } }));
      s = out.session;
      if (!out.res.ok) throw new PosError(out.res.status, `Could not read ${path}`);
      const j = (await out.res.json()) as { documents?: any[]; nextPageToken?: string };
      docs.push(...(j.documents ?? []).map((d) => docToObject(d)));
      pageToken = j.nextPageToken;
    } while (pageToken);
    return { docs, session: s };
  }

  /** What this sede sells right now: general products with the sede's overrides on top, inactive ones removed. */
  async menu(session: PosSession): Promise<PosMenu & { session: PosSession }> {
    const general = await this.listAll(session, `empresas/${this.cfg.company}/products`);
    const local = await this.listAll(general.session, `empresas/${this.cfg.company}/sedes/${this.cfg.sede}/products`);
    const cats = await this.listAll(local.session, `empresas/${this.cfg.company}/categorias`);
    const opts = await this.listAll(cats.session, `empresas/${this.cfg.company}/opcionesProducto`);
    const byCategory = new Map<string, string[]>(cats.docs.map((c) => [String(c.nombre), (c.opciones ?? []) as string[]]));
    const groups: PosOptionGroup[] = opts.docs.map((g) => ({
      id: g.id,
      valores: ((g.valores ?? []) as unknown[]).map((v) =>
        typeof v === "string" ? { nombre: v, precio: 0 } : { nombre: String((v as any).nombre), precio: Number((v as any).precio ?? 0) },
      ),
    }));
    const overrides = new Map(local.docs.map((d) => [d.id, d]));
    const soldHere = (e: unknown): boolean =>
      e == null || (Array.isArray(e) ? e.includes(this.cfg.sede) : Boolean((e as Record<string, unknown>)[this.cfg.sede]));
    const products = general.docs
      .map((d) => ({ ...d, ...(overrides.get(d.id) ?? {}) }))
      .filter((d) => d.activo !== false && soldHere(d.enabledSedes))
      .map((d): PosProduct => ({
        id: d.id,
        nombre: String(d.nombre ?? ""),
        precio: Number(d.precio ?? 0),
        categoria: d.categoria,
        activo: true,
        opciones: d.opciones ?? [],
        opcionesExcluidas: d.opcionesExcluidas ?? [],
        grupos: [...new Set([...(byCategory.get(d.categoria) ?? []), ...((d.opciones ?? []) as string[])])].filter(
          (g) => !((d.opcionesExcluidas ?? []) as string[]).includes(g),
        ),
      }));
    return { products, groups, session: opts.session };
  }

  /** Sends the order. A repeated send (same documentId) answers 409 and counts as already sent. */
  async sendOrder(session: PosSession, order: PosOrderInput): Promise<{ name: string; session: PosSession }> {
    const path = `empresas/${this.cfg.company}/sedes/${this.cfg.sede}/pedidosWeb`;
    const body = {
      uid: session.uid,
      codigo: order.codigo,
      estado: "nuevo",
      canal: "whatsapp-ia",
      fecha: colombiaDate(this.now()),
      sede: this.cfg.sede,
      cliente: { ...order.cliente, telefono: posPhone(order.cliente.telefono) },
      ...(order.nota ? { nota: order.nota } : {}),
      pago: order.pago,
      ...(order.pago === "transferencia" ? { pagoAnunciado: "Transferencia" } : {}),
      ...(order.pagaCon ? { pagaCon: order.pagaCon } : {}),
      ...(order.domicilioVisto ? { domicilioVisto: order.domicilioVisto } : {}),
      totalVisto: order.totalVisto,
      items: order.items,
    };
    const fields = (toFirestore(body) as any).mapValue.fields;
    const out = await this.authed(session, (t) =>
      this.http(`${this.base}/${path}?documentId=${encodeURIComponent(order.documentId)}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
        body: JSON.stringify({ fields }),
      }),
    );
    const name = `projects/${this.cfg.projectId}/databases/(default)/documents/${path}/${order.documentId}`;
    if (out.res.status === 409) return { name, session: out.session };
    if (!out.res.ok) throw new PosError(out.res.status, "The point of sale did not take the order");
    return { name: ((await out.res.json()) as { name?: string }).name ?? name, session: out.session };
  }

  /**
   * The kitchen's typical minutes right now (guide 8.1). null when the point of sale has no reliable figure.
   * Stale data (over 30 min) falls back to what is normal for the last days.
   */
  async kitchenMinutes(session: PosSession): Promise<{ minutes: number | null; session: PosSession }> {
    const url = `${this.base}/empresas/${this.cfg.company}/sedes/${this.cfg.sede}/tiempos/actual`;
    const out = await this.authed(session, (t) => this.http(url, { headers: { Authorization: `Bearer ${t}` } }));
    if (out.res.status === 404) return { minutes: null, session: out.session };
    if (!out.res.ok) throw new PosError(out.res.status, "Could not read the kitchen time from the point of sale");
    const d = docToObject<{ minutos?: number | null; normal?: number | null; actualizado?: string | null }>((await out.res.json()) as any);
    const fresh = d.actualizado ? this.now().getTime() - new Date(d.actualizado).getTime() <= 30 * 60_000 : false;
    const minutes = fresh ? d.minutos ?? d.normal : d.normal;
    return { minutes: typeof minutes === "number" && minutes > 0 ? minutes : null, session: out.session };
  }

  async orderState(session: PosSession, name: string): Promise<{ state: PosOrderState; session: PosSession }> {
    const out = await this.authed(session, (t) => this.http(`https://firestore.googleapis.com/v1/${name}`, { headers: { Authorization: `Bearer ${t}` } }));
    if (!out.res.ok) throw new PosError(out.res.status, "Could not read the order from the point of sale");
    const d = docToObject<PosOrderState>((await out.res.json()) as any);
    return { state: { estado: d.estado, turno: d.turno, mensaje: d.mensaje, avance: d.avance, total: d.total, domicilio: d.domicilio }, session: out.session };
  }
}
