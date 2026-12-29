import { isPickup, itemLabel, type Order } from "../domain/order";
import type { PosMenu, PosOptionGroup, PosOrderInput, PosOrderItem, PosProduct } from "./posClient";

// The bot and the point of sale name the same dish differently
// ("Hamburguesa quesuda sencilla" / "QUESUDA Sencilla", "Picada de carne llanera personal" / "CARNE PERSONAL").
const FILLER = new Set(["de", "la", "el", "con", "a", "s", "x", "y", "hamburguesa", "picada", "llanera", "papas", "papa", "francesa"]);
// Same dish, unrelated names: nothing to infer from the words.
const ALIASES: Record<string, string> = { hamburguesa_quesuda_doble: "quesuda especial" };

const plain = (s: string): string => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9ñ]+/g, " ").trim();
const tokens = (s: string): string[] => plain(s).split(" ").filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));
const core = (s: string): string[] => tokens(s).filter((w) => !FILLER.has(w));

/** The point of sale product for one of the bot's: same name, a known alias, or same price and same key words. */
export function matchPosProduct(bot: { productId: string; name: string; unitPriceCop: number }, products: PosProduct[]): PosProduct | undefined {
  const exact = products.find((p) => plain(p.nombre) === plain(bot.name));
  if (exact) return exact;
  const alias = ALIASES[bot.productId];
  if (alias) return products.find((p) => plain(p.nombre) === alias);
  const mine = core(bot.name);
  const near = products.filter((p) => {
    const theirs = core(p.nombre);
    if (!theirs.length || !mine.length || p.precio !== bot.unitPriceCop) return false;
    return theirs.every((w) => mine.includes(w)) || mine.every((w) => theirs.includes(w));
  });
  return near.length === 1 ? near[0] : undefined;
}

// How customers say each sauce → the word that identifies the point of sale's value.
const SAUCE_WORDS: Record<string, string[]> = {
  bbq: ["bbq"], "miel mostaza": ["miel mostaza", "miel"], picante: ["picante", "hot"], "sin salsa": ["sin salsa"], aparte: ["aparte"],
  tomate: ["tomate", "roja"], mostaza: ["mostaza"], rosada: ["rosada"], ajo: ["ajo"], "dulce maiz": ["maiz"], tartara: ["tartara"],
  pina: ["pina"], todas: ["todas"],
};

function pick(group: PosOptionGroup | undefined, text: string): { grupo: string; opcion: string; cantidad: number; precio: number }[] {
  if (!group || !text) return [];
  const t = ` ${plain(text)} `;
  return group.valores
    .filter((v) => (SAUCE_WORDS[plain(v.nombre)] ?? [plain(v.nombre)]).some((w) => t.includes(` ${w} `)))
    // "mostaza" alone is not the wings' "miel mostaza".
    .filter((v) => !(plain(v.nombre) === "mostaza" && /miel mostaza/.test(t) && !/mostaza.*mostaza/.test(t)))
    .map((v) => ({ grupo: group.id, opcion: v.nombre, cantidad: 1, precio: v.precio }));
}

/** Options the point of sale understands, read from the kitchen note. The full note still travels as text. */
function optionsFor(product: PosProduct, notes: string | undefined, pickup: boolean, groups: PosOptionGroup[]): PosOrderItem["opciones"] {
  const group = (id: string) => (product.grupos.includes(id) ? groups.find((g) => g.id === id) : undefined);
  const note = plain(notes ?? "");
  // "alitas en bbq, papas con rosada": what comes after "papas" is for the fries.
  const cut = note.search(/\bpapas?\b/);
  const wings = cut >= 0 ? note.slice(0, cut) : note;
  const fries = cut >= 0 ? note.slice(cut) : product.grupos.includes("Salsas Alitas") ? "" : note;
  const place = group("Lugar Consumo")?.valores.find((v) => plain(v.nombre) === (pickup ? "pasan" : "domicilio"));
  return [
    ...pick(group("Salsas Alitas"), wings),
    ...pick(group("Salsas Papas"), fries),
    ...pick(group("Sin Hamburguesa"), note),
    ...(place ? [{ grupo: "Lugar Consumo", opcion: place.nombre, cantidad: 1, precio: place.precio }] : []),
  ];
}

// Words that say nothing by themselves once the sauce is an option: "alitas bañadas en BBQ", "papas con rosada".
const NOTE_FILLER = new Set(["alitas", "alita", "papas", "papa", "banadas", "banada", "en", "con", "las", "la", "los", "el", "de", "y", "salsa", "salsas", "van", "va", "hamburguesa"]);

/**
 * What the options did not capture ("bien asada", "8 en BBQ y 8 en miel mostaza", "pero poquitas"):
 * the kitchen ticket must not repeat as a note the sauces it already prints as options.
 */
function leftover(notes: string | undefined, product: PosProduct, groups: PosOptionGroup[]): string {
  const mine = groups.filter((g) => product.grupos.includes(g.id) && g.id !== "Lugar Consumo");
  return (notes ?? "")
    .split(/[,;.]/)
    .map((part) => part.trim())
    .filter((part) => {
      const picked = mine.flatMap((g) => pick(g, part));
      if (!part || !picked.length) return Boolean(part);
      const known = new Set(picked.flatMap((o) => [...plain(o.opcion).split(" "), ...(SAUCE_WORDS[plain(o.opcion)] ?? []).flatMap((w) => w.split(" "))]));
      return plain(part).split(" ").some((w) => !NOTE_FILLER.has(w) && !known.has(w));
    })
    .join(", ");
}

const cop = (n: number): string => `$${n.toLocaleString("es-CO")}`;

/** The bot's order in the shape the point of sale takes. Items it does not sell there go in the note, never dropped silently. */
export function buildPosOrder(order: Order, menu: PosMenu): { input: PosOrderInput; unmatched: string[] } {
  const pickup = isPickup(order);
  const items: PosOrderItem[] = [];
  const unmatched: string[] = [];
  for (const item of order.items) {
    const product = matchPosProduct(item, menu.products);
    if (!product) {
      unmatched.push(`${itemLabel(item)} ${cop(item.unitPriceCop)}`);
      continue;
    }
    const opciones = optionsFor(product, item.notes, pickup, menu.groups);
    items.push({
      id: product.id,
      nombre: product.nombre,
      cantidad: item.quantity,
      precioVisto: item.unitPriceCop + opciones.reduce((sum, o) => sum + o.precio, 0),
      opciones,
      ...(leftover(item.notes, product, menu.groups) ? { nota: leftover(item.notes, product, menu.groups).slice(0, 200) } : {}),
    });
  }
  // WhatsApp hides some numbers behind a long id; the customer's own "Cel: 300..." in the address is the one to call.
  const own = /cel:?\s*(\d[\d\s]{8,14})/i.exec(order.deliveryAddress)?.[1]?.replace(/\D/g, "");
  const chat = order.customerPhone.replace(/\D/g, "");
  const phone = own ?? (/^\d{10,13}$/.test(chat) ? chat : "");
  // "Cra 1 # 2-3. Paga con $50.000": the bill the customer pays with travels in the address.
  const bill = order.paymentMethod === "cash" ? Number(/paga con \$?\s*([\d.]+)/i.exec(order.deliveryAddress)?.[1]?.replace(/\./g, "")) : NaN;
  // The ticket is for the kitchen and the courier: only what is missing from it goes in the note.
  const nota = [
    // The cashier can still edit the first order while it is in the kitchen: this one is to be added to it.
    ...(order.additionOf ? [`ADICIÓN al pedido ${String(order.additionOf % 10000).padStart(4, "0")} del mismo cliente: va junto, NO cobrar otro domicilio`] : []),
    ...(unmatched.length ? [`FALTA AGREGAR (no está en el sistema): ${unmatched.join("; ")}`] : []),
  ].join(" · ");
  return {
    unmatched,
    input: {
      // One id per order: a repeated send answers 409 instead of duplicating it. Built from the order's own
      // random id, not the phone: any session can read an order whose path it can guess (seen 24 Dec 2026).
      documentId: `wa-${order.number}-${order.id.replace(/[^A-Za-z0-9]/g, "")}`,
      codigo: String(order.number % 10000).padStart(4, "0"),
      cliente: {
        nombre: order.customerName.slice(0, 80),
        // Customers who hide their number have no phone: the point of sale still wants 7 digits.
        telefono: phone.length >= 7 ? phone : "0000000",
        direccion: pickup ? "" : order.deliveryAddress.slice(0, 200),
        ...(pickup ? {} : { sector: order.zone.replace(/^Sector /, "") }),
      },
      ...(nota ? { nota: nota.slice(0, 500) } : {}),
      pago: order.paymentMethod === "transfer" ? "transferencia" : "efectivo",
      ...(bill > 0 ? { pagaCon: bill } : {}),
      ...(order.deliveryFeeCop > 0 ? { domicilioVisto: order.deliveryFeeCop } : {}),
      totalVisto: order.totalCop - order.deliveryFeeCop,
      items,
    },
  };
}
