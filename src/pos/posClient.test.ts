import { describe, it, expect } from "vitest";
import { colombiaDate, PosClient, PosError, posPhone, type PosSession } from "./posClient";
import { docToObject, fromFirestore, toFirestore } from "./firestoreCodec";

const cfg = { apiKey: "key", projectId: "proj", company: "shop", sede: "20_de_Julio" };
const now = new Date("2026-12-18T23:30:00Z");
const session = (over: Partial<PosSession> = {}): PosSession => ({ idToken: "t1", refreshToken: "r1", uid: "u1", expiresAt: now.getTime() + 3600_000, ...over });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fs = (name: string, o: object) => ({ name, fields: (toFirestore(o) as any).mapValue.fields });

/** Answers each call in order and records what was asked. */
function fakeHttp(answers: Response[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const http = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return answers.shift() ?? json(500, {});
  }) as unknown as typeof fetch;
  return { http, calls };
}

const order = {
  documentId: "wa-3001234567-20261218T1830",
  codigo: "K7Q2",
  cliente: { nombre: "Ana", telefono: "573001234567", direccion: "" },
  pago: "transferencia" as const,
  domicilioVisto: 4000,
  totalVisto: 32000,
  items: [{ id: "AbC", nombre: "Taco mixto", cantidad: 2, precioVisto: 15000, opciones: [] }],
};

describe("firestore codec", () => {
  it("round-trips an order-shaped object", () => {
    const o = { a: "x", n: 3, f: 1.5, b: true, z: null, l: [{ g: "Salsas", p: 0 }] };
    expect(fromFirestore(toFirestore(o))).toEqual(o);
    expect(toFirestore(3)).toEqual({ integerValue: "3" });
    expect(docToObject(fs("x/y/AbC", { nombre: "Taco" }))).toEqual({ id: "AbC", nombre: "Taco" });
  });
});

describe("PosClient", () => {
  it("uses Colombia's date and a phone without country code", () => {
    // 23:30 UTC is still the 18th in Colombia; 03:00 UTC the next day is also the 18th there.
    expect(colombiaDate(new Date("2026-12-19T03:00:00Z"))).toBe("2026-12-18");
    expect(posPhone("+57 300 123 4567")).toBe("3001234567");
  });

  it("opens an anonymous session", async () => {
    const { http, calls } = fakeHttp([json(200, { idToken: "t", refreshToken: "r", localId: "u", expiresIn: "3600" })]);
    const s = await new PosClient(cfg, http, () => now).createSession();
    expect(s).toEqual({ idToken: "t", refreshToken: "r", uid: "u", expiresAt: now.getTime() + 3600_000 });
    expect(calls[0].url).toContain("accounts:signUp?key=key");
  });

  it("builds the menu of the sede: overrides win, inactive and other-sede products are left out", async () => {
    const { http } = fakeHttp([
      json(200, {
        documents: [
          fs("p/A", { nombre: "Taco", precio: 14000, activo: true, categoria: "Tacos", opcionesExcluidas: ["Lugar"] }),
          fs("p/B", { nombre: "Alitas", precio: 10000, activo: true }),
          fs("p/C", { nombre: "Solo Belén", precio: 5000, activo: true, enabledSedes: ["Belen"] }),
        ],
        nextPageToken: "more",
      }),
      json(200, { documents: [fs("p/D", { nombre: "Perro", precio: 9000, enabledSedes: { "20_de_Julio": true } })] }),
      json(200, { documents: [fs("s/A", { precio: 15000 }), fs("s/B", { activo: false })] }),
      json(200, { documents: [fs("c/1", { nombre: "Tacos", opciones: ["Salsas", "Lugar"] })] }),
      json(200, { documents: [fs("o/Salsas", { valores: ["BBQ", { nombre: "Queso", precio: 3000 }] })] }),
    ]);
    const { products, groups } = await new PosClient(cfg, http, () => now).menu(session());
    expect(products.map((p) => [p.id, p.precio])).toEqual([["A", 15000], ["D", 9000]]);
    expect(products[0].grupos).toEqual(["Salsas"]);
    expect(groups).toEqual([{ id: "Salsas", valores: [{ nombre: "BBQ", precio: 0 }, { nombre: "Queso", precio: 3000 }] }]);
  });

  it("sends the order as the guide asks", async () => {
    const { http, calls } = fakeHttp([json(200, { name: "projects/proj/x/pedidosWeb/doc1" })]);
    const { name } = await new PosClient(cfg, http, () => now).sendOrder(session(), order);
    expect(name).toBe("projects/proj/x/pedidosWeb/doc1");
    expect(calls[0].url).toContain("/empresas/shop/sedes/20_de_Julio/pedidosWeb?documentId=wa-3001234567-20261218T1830");
    const sent = fromFirestore({ mapValue: { fields: JSON.parse(String(calls[0].init?.body)).fields } });
    expect(sent).toMatchObject({
      uid: "u1", estado: "nuevo", canal: "whatsapp-ia", fecha: "2026-12-18", sede: "20_de_Julio", codigo: "K7Q2",
      pago: "transferencia", pagoAnunciado: "Transferencia", domicilioVisto: 4000, totalVisto: 32000, cliente: { nombre: "Ana", telefono: "3001234567", direccion: "" },
    });
    expect(sent.items).toHaveLength(1);
  });

  it("treats a repeated send (409) as already sent", async () => {
    const { http } = fakeHttp([json(409, {})]);
    const { name } = await new PosClient(cfg, http, () => now).sendOrder(session(), order);
    expect(name).toContain("pedidosWeb/wa-3001234567-20261218T1830");
  });

  it("fails loudly when the point of sale rejects the order", async () => {
    const { http } = fakeHttp([json(403, {})]);
    await expect(new PosClient(cfg, http, () => now).sendOrder(session(), order)).rejects.toBeInstanceOf(PosError);
  });

  it("renews the token on a 401 and before it expires", async () => {
    const renewed = json(200, { id_token: "t2", refresh_token: "r2", expires_in: "3600" });
    const a = fakeHttp([json(401, {}), renewed, json(200, fs("o/1", { estado: "aceptado", turno: 42, mensaje: "20 min" }))]);
    const out = await new PosClient(cfg, a.http, () => now).orderState(session(), "o/1");
    expect(out.state).toEqual({ estado: "aceptado", turno: 42, mensaje: "20 min" });
    expect(out.session.idToken).toBe("t2");
    expect((a.calls[2].init?.headers as Record<string, string>).Authorization).toBe("Bearer t2");

    const b = fakeHttp([json(200, { id_token: "t3", refresh_token: "r3", expires_in: "3600" }), json(200, fs("o/1", { estado: "nuevo" }))]);
    await new PosClient(cfg, b.http, () => now).orderState(session({ expiresAt: now.getTime() + 60_000 }), "o/1");
    expect(b.calls[0].url).toContain("securetoken");
  });
});

describe("kitchen time", () => {
  const doc = (fields: Record<string, unknown>) => json(200, { name: "x/tiempos/actual", fields: (toFirestore(fields) as any).mapValue.fields });
  it("gives the kitchen's minutes, what is normal when the figure is stale, and nothing when there is none", async () => {
    const fresh = fakeHttp([doc({ minutos: 19, normal: 12, actualizado: new Date(now.getTime() - 5 * 60_000).toISOString() })]);
    expect((await new PosClient(cfg, fresh.http, () => now).kitchenMinutes(session())).minutes).toBe(19);
    const stale = fakeHttp([doc({ minutos: 19, normal: 12, actualizado: new Date(now.getTime() - 3 * 3600_000).toISOString() })]);
    expect((await new PosClient(cfg, stale.http, () => now).kitchenMinutes(session())).minutes).toBe(12);
    const none = fakeHttp([json(404, {})]);
    expect((await new PosClient(cfg, none.http, () => now).kitchenMinutes(session())).minutes).toBeNull();
  });
});
