import { delayed, soldOut } from "./runtimeSettings";
export interface Product {
  id: string;
  name: string;
  priceCop: number;
  /** product_retailer_id in the WhatsApp catalog, when known. */
  retailerId?: string;
  /** What it comes with, in customer words (from the point of sale's recipes, 24 Dec 2026). */
  has?: string;
}

// Full product list and prices from the shop's point of sale (owner, 16 Dec 2026).
// Left out on purpose: breakfasts, lunches, trays, calentado, soup, rice and the claro/guarapo glasses
// are a different business line, not sold through this bot.
// The bot sends the WhatsApp catalog when asked for the menu (owner's choice, 17 Dec 2026).
// The 10 catalog products are mapped by retailerId (from a full cart the owner sent, 17 Dec 2026).
// A product added to the catalog later arrives unnamed; the bot then asks the customer which one it is.
export const CATALOG_ENABLED = true;

// Meta requires a product thumbnail on catalog messages (Papa's club).
export const CATALOG_THUMBNAIL_RETAILER_ID = "grn0mye6y0";

// Sauce options the bot may offer (given by the business, Dec 2026).
// Empty list = the bot asks openly and writes down what the customer says.
export const WING_SAUCES: string[] = ["BBQ", "miel mostaza", "picante"];
export const FRIES_SAUCES: string[] = ["rosada", "roja", "piña", "maíz", "ajo", "tártara", "BBQ", "mostaza", "de la casa"];

const MENU: Product[] = [
  { id: "alitas_4", name: "Combo 4 alitas con papas a la francesa", priceCop: 10000, retailerId: "7qepppebuq" },
  { id: "alitas_8", name: "Combo 8 alitas con papas a la francesa", priceCop: 18000 },
  { id: "alitas_16", name: "Combo 16 alitas con papas a la francesa", priceCop: 34000 },
  { id: "alitas_20", name: "Combo 20 alitas con papas a la francesa", priceCop: 42000 },
  { id: "alitas_30", name: "Combo 30 alitas con papas a la francesa", priceCop: 62000 },
  { id: "hamburguesa_artesanal_doble", name: "Hamburguesa artesanal doble", priceCop: 21000, retailerId: "8s3viyp0e0", has: "pan artesanal, carne artesanal, tocineta, queso crema, lonchitas, pepino y cebolla caramelizados, tomate, lechuga y salsas" },
  { id: "hamburguesa_artesanal_sencilla", name: "Hamburguesa artesanal sencilla", priceCop: 15000, retailerId: "d25rxq8jst", has: "pan artesanal, carne artesanal, tocineta, queso crema, pepino y cebolla caramelizados, tomate y lechuga" },
  { id: "hamburguesa_quesuda_artesanal", name: "Hamburguesa quesuda artesanal", priceCop: 18000, has: "pan quesuda, carne artesanal, queso mozzarella, tocineta, cebolla caramelizada, ensalada dulce, tomate, lechuga y salsas" },
  { id: "hamburguesa_quesuda_doble", name: "Hamburguesa quesuda doble", priceCop: 21000, retailerId: "wcgflg9pfz", has: "pan quesuda, carne, queso mozzarella, tocineta, cebolla caramelizada, ripio de papa, ensalada dulce, tomate, lechuga y salsas" },
  { id: "hamburguesa_quesuda_sencilla", name: "Hamburguesa quesuda sencilla", priceCop: 15000, retailerId: "reuwl3erdh", has: "pan quesuda, carne, queso mozzarella, tocineta, cebolla caramelizada, ripio de papa, ensalada dulce y salsas" },
  { id: "papas_callejera", name: "Papa's callejera", priceCop: 19000, retailerId: "o2flq0e4t8", has: "papas, salchicha, tocineta, queso mozzarella, queso crema, salsa tipo cheddar, guacamole, maduritos, maicitos y salsas" },
  { id: "papas_club", name: "Papa's club", priceCop: 25000, retailerId: "grn0mye6y0", has: "papas, carne desmechada, guacamole, queso mozzarella, queso crema, maduritos, maicitos y salsas" },
  { id: "papas_gourmet", name: "Papa's gourmet", priceCop: 21000, retailerId: "ii49gvfsu4", has: "papas, pollo desmechado, salchicha ranchera, queso mozzarella, queso club, pico de gallo, maicitos y salsas" },
  { id: "taco_mixto", name: "Taco mixto", priceCop: 15000, retailerId: "0mwnyt11js", has: "tortilla, guacamole, tomate, lechuga, BBQ y salsa de ajo" },
  { id: "taco_paisa", name: "Taco paisa", priceCop: 14000, retailerId: "ky3nzoz0ug", has: "tortilla, guacamole, queso club, tomate, lechuga, BBQ y salsa de ajo" },
  { id: "taco_ranchero", name: "Taco ranchero", priceCop: 14000, retailerId: "6d55uvqhzl", has: "tortilla, guacamole, queso club, tomate, lechuga, BBQ y salsa de ajo" },
  { id: "acqua", name: "Acqua", priceCop: 3000 },
  { id: "adicion_de_yuca", name: "Adicion de yuca", priceCop: 4000 },
  { id: "adicion_papa_vapor", name: "Adicion papa vapor", priceCop: 4000 },
  { id: "adicion_de_alita", name: "Adición de Alita", priceCop: 3000 },
  { id: "adicion_de_queso_club", name: "Adición de queso club", priceCop: 3000 },
  { id: "adicion_de_salchicha_ranchera", name: "Adición de salchicha ranchera", priceCop: 3000 },
  { id: "adicion_de_tocineta", name: "Adición de Tocineta", priceCop: 3000 },
  { id: "agua_pool", name: "Agua Pool", priceCop: 3000 },
  { id: "agua_saborisada_brisa", name: "Agua saborisada brisa", priceCop: 3000 },
  { id: "bretana", name: "Bretaña", priceCop: 4000 },
  { id: "carne_desmechada", name: "Carne Desmechada", priceCop: 6000 },
  { id: "carne_extra", name: "Picada de carne llanera extra", priceCop: 40000 },
  { id: "carne_grande", name: "Picada de carne llanera grande", priceCop: 30000 },
  { id: "carne_jumbo", name: "Picada de carne llanera jumbo", priceCop: 50000 },
  { id: "carne_mediana", name: "Picada de carne llanera mediana", priceCop: 25000 },
  { id: "carne_pequena", name: "Picada de carne llanera pequeña", priceCop: 15000 },
  { id: "carne_personal", name: "Picada de carne llanera personal", priceCop: 20000, has: "carne, papa, arepa, chorizo, guacamole y salsa tártara" },
  { id: "cerveza_lata", name: "Cerveza lata", priceCop: 4000 },
  { id: "chorizo_con_papa_y_yuca", name: "Chorizo con papa y yuca", priceCop: 10000 },
  { id: "coca_cola_1_5", name: "Coca cola 1.5", priceCop: 8000 },
  { id: "coca_cola_400", name: "Coca cola 400", priceCop: 4000 },
  { id: "coca_cola_400_zero", name: "Coca cola 400 zero", priceCop: 4000 },
  { id: "coca_cola_mini", name: "Coca cola mini", priceCop: 3000 },
  { id: "crispetas_de_pollo", name: "Crispetas De Pollo", priceCop: 15000, has: "trozos de pechuga apanados con papas" },
  { id: "del_valle_1_5", name: "del valle 1.5", priceCop: 7000 },
  { id: "del_valle_400", name: "Del valle 400", priceCop: 4000 },
  { id: "guacamole", name: "Guacamole", priceCop: 2000 },
  { id: "hatsu", name: "Hatsu", priceCop: 6000 },
  { id: "hit_500", name: "Hit 500", priceCop: 4000 },
  { id: "jugo_de_guanabana_en_leche", name: "Jugo de guanábana en leche", priceCop: 7000 },
  { id: "jugo_de_mango_en_agua", name: "Jugo de mango en agua", priceCop: 6000 },
  { id: "jugo_de_mango_en_leche", name: "Jugo de mango en leche", priceCop: 7000 },
  { id: "jugo_de_maracuya_en_agua", name: "Jugo de maracuyá en agua", priceCop: 6000 },
  { id: "jugo_de_maracuya_en_leche", name: "Jugo de maracuyá en leche", priceCop: 7000 },
  { id: "jugo_de_mora_en_agua", name: "Jugo de mora en agua", priceCop: 6000 },
  { id: "jugo_de_mora_en_leche", name: "Jugo de mora en leche", priceCop: 7000 },
  { id: "limonada_de_cereza", name: "Limonada de cereza", priceCop: 10000 },
  { id: "limonada_de_coco", name: "Limonada de coco", priceCop: 10000 },
  { id: "limonada_de_sandia", name: "Limonada de sandia", priceCop: 10000 },
  { id: "malta", name: "Malta", priceCop: 4000 },
  { id: "mr_tea", name: "Mr Tea", priceCop: 4000 },
  { id: "pepino_caramelizado", name: "Pepino caramelizado", priceCop: 1500 },
  { id: "perra", name: "Perra", priceCop: 14000, has: "pan, tocineta, queso mozzarella, ripio de papa, ensalada dulce y salsas (sin salchicha)" },
  { id: "perro", name: "Perro", priceCop: 14000, has: "pan, salchicha, tocineta, queso mozzarella, ripio de papa, ensalada dulce y salsas" },
  { id: "pico_de_gallo", name: "Pico de Gallo", priceCop: 2000 },
  { id: "pollo_desmechado", name: "Pollo Desmechado", priceCop: 6000 },
  { id: "porcion_de_papas", name: "Porción de Papas", priceCop: 4000 },
  { id: "postobon_1_5", name: "Postobon 1.5", priceCop: 7000 },
  { id: "postobon_400", name: "Postobon 400", priceCop: 4000 },
  { id: "queso_mozarela", name: "Queso Mozarela", priceCop: 5000 },
  { id: "sabores_1_5_coca_cola", name: "Sabores 1,5 coca cola", priceCop: 8000 },
  { id: "sabores_coca_cola_400", name: "Sabores Coca cola 400", priceCop: 4000 },
  // Customers ask for it by name (owner, 22 Dec 2026: same price as the other sodas).
  { id: "quatro_400", name: "Quatro 400", priceCop: 4000 },
  { id: "quatro_1_5", name: "Quatro 1.5", priceCop: 8000 },
  { id: "salsa_queso_cheddar", name: "Salsa Queso Cheddar", priceCop: 2000 },
];

export function getMenu(): Product[] {
  return MENU;
}

export function findProduct(id: string): Product | undefined {
  return MENU.find((p) => p.id === id);
}

export function findProductByRetailerId(retailerId: string): Product | undefined {
  return MENU.find((p) => p.retailerId === retailerId);
}

/** "unos 40 min más" / "más de lo normal" for a product running late today; null when on time. */
export function delayText(id: string, now: Date = new Date()): string | null {
  const d = delayed(now);
  if (!(id in d)) return null;
  return d[id] > 0 ? `hoy está demorado: unos ${d[id]} minutos` : "hoy está demorado más de lo normal";
}

export const isSoldOut = (id: string, now: Date = new Date()): boolean => soldOut(now).includes(id);

const words = (s: string): string[] =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9ñ ]/g, " ").split(/\s+/).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));

/** Products whose name has every word staff typed: "alitas" finds all the wing combos, "taco mixto" just one. */
export function searchProducts(text: string): Product[] {
  const q = words(text).filter((w) => !["de", "la", "el", "los", "las", "con"].includes(w));
  if (!q.length) return [];
  const has = (p: Product) => {
    const name = words(p.name);
    return q.every((w) => name.some((n) => n === w || (w.length > 3 && n.startsWith(w))));
  };
  const all = MENU.filter(has);
  // "papas" means the Papa's dishes, not every combo that comes with fries.
  const leading = all.filter((p) => words(p.name)[0] === q[0] || words(p.name)[0].startsWith(q[0]));
  return leading.length ? leading : all;
}
