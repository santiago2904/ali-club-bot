export interface Product {
  id: string;
  name: string;
  priceCop: number;
  /** product_retailer_id in the WhatsApp catalog, when known. */
  retailerId?: string;
}

// Full product list and prices from the shop's point of sale (owner, 16 Dec 2026).
// retailerIds (WhatsApp catalog codes) are known for two products only; the rest need the catalog export.
// The bot does not send the WhatsApp catalog for now (owner, Dec 2026): most catalog codes are unknown,
// so carts arrived without product names. Carts a customer sends on their own are still accepted.
export const CATALOG_ENABLED = false;

// Meta requires a product thumbnail on catalog messages (Papa's club).
export const CATALOG_THUMBNAIL_RETAILER_ID = "grn0mye6y0";

// Sauce options the bot may offer (given by the business, Dec 2026).
// Empty list = the bot asks openly and writes down what the customer says.
export const WING_SAUCES: string[] = ["BBQ", "miel mostaza", "picante"];
export const FRIES_SAUCES: string[] = ["rosada", "roja", "piña", "maíz", "ajo", "tártara", "BBQ", "mostaza"];

const MENU: Product[] = [
  { id: "alitas_4", name: "Combo 4 alitas con papas a la francesa", priceCop: 10000, retailerId: "7qepppebuq" },
  { id: "alitas_8", name: "Combo 8 alitas con papas a la francesa", priceCop: 18000 },
  { id: "alitas_16", name: "Combo 16 alitas con papas a la francesa", priceCop: 34000 },
  { id: "alitas_20", name: "Combo 20 alitas con papas a la francesa", priceCop: 42000 },
  { id: "alitas_30", name: "Combo 30 alitas con papas a la francesa", priceCop: 62000 },
  { id: "hamburguesa_artesanal_doble", name: "Hamburguesa artesanal doble", priceCop: 21000 },
  { id: "hamburguesa_artesanal_sencilla", name: "Hamburguesa artesanal sencilla", priceCop: 15000 },
  { id: "hamburguesa_quesuda_artesanal", name: "Hamburguesa quesuda artesanal", priceCop: 18000 },
  { id: "hamburguesa_quesuda_doble", name: "Hamburguesa quesuda especial", priceCop: 21000 },
  { id: "hamburguesa_quesuda_sencilla", name: "Hamburguesa quesuda sencilla", priceCop: 15000 },
  { id: "papas_callejera", name: "Papa's callejera", priceCop: 19000 },
  { id: "papas_club", name: "Papa's club", priceCop: 25000, retailerId: "grn0mye6y0" },
  { id: "papas_gourmet", name: "Papa's gourmet", priceCop: 21000 },
  { id: "taco_mixto", name: "Taco mixto", priceCop: 15000 },
  { id: "taco_paisa", name: "Taco paisa", priceCop: 14000 },
  { id: "taco_ranchero", name: "Taco ranchero", priceCop: 14000 },
  { id: "acqua", name: "Acqua", priceCop: 3000 },
  { id: "adicion_de_yuca", name: "Adicion de yuca", priceCop: 4000 },
  { id: "adicion_papa_vapor", name: "Adicion papa vapor", priceCop: 4000 },
  { id: "adicion_de_alita", name: "Adición de Alita", priceCop: 3000 },
  { id: "adicion_de_queso_club", name: "Adición de queso club", priceCop: 3000 },
  { id: "adicion_de_salchicha_ranchera", name: "Adición de salchicha ranchera", priceCop: 3000 },
  { id: "adicion_de_tocineta", name: "Adición de Tocineta", priceCop: 3000 },
  { id: "agua_pool", name: "Agua Pool", priceCop: 3000 },
  { id: "agua_saborisada_brisa", name: "Agua saborisada brisa", priceCop: 3000 },
  { id: "almuerzo_sencillo", name: "Almuerzo sencillo", priceCop: 13000 },
  { id: "bandeja_sencilla", name: "Bandeja sencilla", priceCop: 10000 },
  { id: "bretana", name: "Bretaña", priceCop: 4000 },
  { id: "carne_desmechada", name: "Carne Desmechada", priceCop: 6000 },
  { id: "carne_extra", name: "Carne extra", priceCop: 40000 },
  { id: "carne_grande", name: "Carne grande", priceCop: 30000 },
  { id: "carne_jumbo", name: "Carne jumbo", priceCop: 50000 },
  { id: "carne_mediana", name: "Carne mediana", priceCop: 25000 },
  { id: "carne_pequena", name: "Carne pequeña", priceCop: 15000 },
  { id: "carne_personal", name: "Carne personal", priceCop: 20000 },
  { id: "cerveza_lata", name: "Cerveza lata", priceCop: 4000 },
  { id: "chorizo_con_papa_y_yuca", name: "Chorizo con papa y yuca", priceCop: 10000 },
  { id: "coca_cola_1_5", name: "Coca cola 1.5", priceCop: 8000 },
  { id: "coca_cola_400", name: "Coca cola 400", priceCop: 4000 },
  { id: "coca_cola_400_zero", name: "Coca cola 400 zero", priceCop: 4000 },
  { id: "coca_cola_mini", name: "Coca cola mini", priceCop: 3000 },
  { id: "crispetas_de_pollo", name: "Crispetas De Pollo", priceCop: 15000 },
  { id: "del_valle_1_5", name: "del valle 1.5", priceCop: 7000 },
  { id: "del_valle_400", name: "Del valle 400", priceCop: 4000 },
  { id: "desayuno_especial", name: "Desayuno especial", priceCop: 7000 },
  { id: "desayuno_sencillo", name: "Desayuno sencillo", priceCop: 5000 },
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
  { id: "perra", name: "Perra", priceCop: 14000 },
  { id: "perro", name: "Perro", priceCop: 14000 },
  { id: "pico_de_gallo", name: "Pico de Gallo", priceCop: 2000 },
  { id: "pollo_desmechado", name: "Pollo Desmechado", priceCop: 6000 },
  { id: "porcion_calentado", name: "Porcion calentado", priceCop: 4000 },
  { id: "porcion_de_arroz", name: "Porcion de arroz", priceCop: 4000 },
  { id: "porcion_sopa", name: "Porcion sopa", priceCop: 6000 },
  { id: "porcion_de_papas", name: "Porción de Papas", priceCop: 4000 },
  { id: "postobon_1_5", name: "Postobon 1.5", priceCop: 7000 },
  { id: "postobon_400", name: "Postobon 400", priceCop: 4000 },
  { id: "queso_mozarela", name: "Queso Mozarela", priceCop: 5000 },
  { id: "sabores_1_5_coca_cola", name: "Sabores 1,5 coca cola", priceCop: 8000 },
  { id: "sabores_coca_cola_400", name: "Sabores Coca cola 400", priceCop: 4000 },
  { id: "salsa_queso_cheddar", name: "Salsa Queso Cheddar", priceCop: 2000 },
  { id: "vaso_claro", name: "Vaso claro", priceCop: 1000 },
  { id: "vaso_guarapo", name: "Vaso guarapo", priceCop: 1000 },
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
