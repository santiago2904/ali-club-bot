import { deliveryEnabledAt, nightRule, setDelivery, zoneCloseAt, zoneFees, zonesOff } from "./runtimeSettings";

// Store pin: ALI CLUB, San Javier, Medellín (from Google Maps).
export const STORE_LOCATION = { lat: 6.2514348, lng: -75.621668 };
// Link the owner shares with customers (Dec 2026).
export const STORE_ADDRESS = "Cra. 109 #39-28, Veinte de Julio, San Javier";
export const STORE_MAP_URL = "https://maps.app.goo.gl/fa5jJp7zReqm4swb8";

// Straight-line distance underestimates real routes (hills, one-ways); scale it up.
const ROAD_FACTOR = 1.4;

// Bands fitted to fees observed in the business's chats (Comuna 13: $4.000–$10.000;
// Laureles out of coverage). Distances are road-adjusted. Hills still cost more than
// distance suggests; staff reviews every order before approving.
const FEE_BANDS: { maxKm: number; feeCop: number }[] = [
  { maxKm: 1.5, feeCop: 4000 },
  // Coverage ends at 2.5 km by road (owner's decision, Dec 2026); beyond that the bot offers pickup.
  { maxKm: 2.5, feeCop: 6000 },
];

// Staff switches delivery off for the day ("domicilio off") when there is no courier.
// Stored in runtimeSettings, so it survives restarts.
export const isDeliveryEnabled = (now: Date = new Date()): boolean => deliveryEnabledAt(now);
/** `resumeAt`: delivery comes back by itself at that time (e.g. the courier arrives at 10 p.m.). */
export function setDeliveryEnabled(on: boolean, resumeAt?: Date, now: Date = new Date()): void {
  setDelivery(on, resumeAt, now);
}

// Sectors with a fixed fee (owner, 16 Dec 2026): stairs and hills make the distance rule wrong there.
// A fixed sector wins over the distance quote, and is covered even beyond the distance limit.
export const FIXED_ZONES: { name: string; feeCop: number; hint?: string }[] = [
  { name: "Filo", feeCop: 4000 },
  { name: "Cancha del 1, 2 y 3", feeCop: 4000 },
  { name: "Reversadero del 1, 2 y 3", feeCop: 4000 },
  { name: "Rancho Lata", feeCop: 4000 },
  { name: "La Cuadra", feeCop: 4000 },
  { name: "Salón Rojo", feeCop: 4000 },
  { name: "Pandora", feeCop: 5000 },
  { name: "Salado", feeCop: 6000 },
  { name: "San Michel", feeCop: 6000 },
  { name: "Nariño", feeCop: 6000 },
  { name: "Pantalla de Agua", feeCop: 6000 },
  { name: "Plan del Che", feeCop: 7000, hint: "también le dicen Plan del Chef" },
  { name: "Viaducto", feeCop: 7000 },
  { name: "4 Esquinas", feeCop: 7000 },
  { name: "Pedro J", feeCop: 7000 },
  { name: "Altos de San Juan", feeCop: 7000 },
  { name: "Tierra Paraíso", feeCop: 7000 },
  { name: "San Javier", feeCop: 7000 },
  { name: "Socorro", feeCop: 7000 },
  { name: "Santa Mónica", feeCop: 7000 },
  { name: "Belencito Corazón", feeCop: 9000 },
  // Admin's list, 26 Dec 2026.
  { name: "Licorera Donde Mano", feeCop: 2000 },
  { name: "Recuerditos", feeCop: 2000 },
  { name: "Donde Parra", feeCop: 4000 },
  { name: "Base de los Soldados", feeCop: 5000 },
  { name: "Iglesia del Salado", feeCop: 5000 },
  // Not the same as Salado ($6.000): admin, 29 Dec 2026.
  { name: "Cancha del Salado", feeCop: 4000 },
  { name: "El Depósito", feeCop: 6000 },
  { name: "Reversadero del Depósito", feeCop: 6000 },
];

const FIXED_ZONE_PREFIX = "Sector ";

export interface Zone { name: string; feeCop: number; hint?: string; off: boolean; closesAt?: number }

/** Minutes of the day in Colombia (UTC-5, no daylight saving). */
export const colombiaMinutes = (now: Date): number => (((now.getUTCHours() + 19) % 24) * 60) + now.getUTCMinutes();

/** A sector that closes at 9 p.m. stays closed through the small hours, until the next day's service. */
export const closedByHour = (closesAt: number | undefined, now: Date): boolean =>
  closesAt !== undefined && closesAt >= 0 && (colombiaMinutes(now) >= closesAt || colombiaMinutes(now) < 6 * 60);

// Places the couriers do not go to at night (owner, 29 Dec 2026): from 7:30 p.m. Monday to Thursday, 7:00 p.m. on
// Fridays, Saturdays and Sundays. Staff changes the list and both hours from the chat ("noche ...").
// A place without a fixed fee (Santa Lucía is quoted by distance) is only a name here.
const NIGHT_DEFAULT = { places: ["Nariño", "Santa Mónica", "Santa Lucía"], weekday: 19 * 60 + 30, weekend: 19 * 60 };
export const nightPlaces = (): string[] => nightRule().places ?? NIGHT_DEFAULT.places;
export const nightHours = (): { weekday: number; weekend: number } => ({
  weekday: nightRule().weekday ?? NIGHT_DEFAULT.weekday,
  weekend: nightRule().weekend ?? NIGHT_DEFAULT.weekend,
});
// A night's service runs past midnight: 1 a.m. on Monday still belongs to Sunday's night.
const serviceDay = (now: Date): number => new Date(now.getTime() - (5 + 6) * 3_600_000).getUTCDay();

/** From which minute of the day a place has no delivery tonight. Staff's own hour for one sector wins; -1 = never. */
export function closesAt(name: string, now: Date = new Date()): number | undefined {
  const own = zoneCloseAt()[name];
  if (own !== undefined) return own < 0 ? undefined : own;
  if (!nightPlaces().includes(name)) return undefined;
  return [0, 5, 6].includes(serviceDay(now)) ? nightHours().weekend : nightHours().weekday;
}

/** Every place with no delivery right now: sectors closed today or by the hour, and the night-only names. */
export function closedPlaces(now: Date = new Date()): string[] {
  const zones = fixedZones(now);
  return [
    ...zones.filter((z) => z.off).map((z) => z.name),
    ...nightPlaces().filter((n) => !zones.some((z) => z.name === n) && closedByHour(closesAt(n, now), now)),
  ];
}

/** Built-in sectors with staff's changes on top: new fees, sectors added from the chat, sectors closed today. */
export function fixedZones(now: Date = new Date()): Zone[] {
  const fees = zoneFees();
  const off = zonesOff(now);
  const builtIn = FIXED_ZONES.map((z) => ({ ...z, feeCop: fees[z.name] ?? z.feeCop }));
  const added = Object.keys(fees)
    .filter((name) => !FIXED_ZONES.some((z) => z.name === name))
    .map((name) => ({ name, feeCop: fees[name] }));
  return [...builtIn, ...added].map((z) => {
    const at = closesAt(z.name, now);
    return { ...z, off: off.includes(z.name) || closedByHour(at, now), ...(at !== undefined ? { closesAt: at } : {}) };
  });
}

/** "la independencia", "INDEPENDENCIA" and "Independencia 2" should all find the same sector. */
export const normalizeText = (s: string): string =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9ñ ]/g, " ").replace(/\b(la|el|los|las|sector|barrio)\b/g, " ").replace(/\s+/g, " ").trim();

/** Exact name first; otherwise the only sector whose name contains the text (or the other way round). */
export function findZone(text: string, now: Date = new Date()): Zone | undefined {
  const q = normalizeText(text);
  if (!q) return undefined;
  const zones = fixedZones(now);
  const exact = zones.find((z) => normalizeText(z.name) === q);
  if (exact) return exact;
  // "por la iglesia del salado" names both Salado and Iglesia del Salado: the longest name said is the one meant.
  const said = zones.filter((z) => q.includes(normalizeText(z.name))).sort((a, b) => b.name.length - a.name.length);
  if (said.length) return said[0];
  const near = zones.filter((z) => normalizeText(z.name).includes(q));
  return near.length === 1 ? near[0] : undefined;
}

export function fixedZoneFee(name: string, now: Date = new Date()): number | undefined {
  return findZone(name, now)?.feeCop;
}

export const fixedZoneLabel = (name: string): string => `${FIXED_ZONE_PREFIX}${name}`;

export function isFixedZone(zone?: string): boolean {
  return Boolean(zone?.startsWith(FIXED_ZONE_PREFIX));
}

export type DeliveryQuote =
  | { covered: true; km: number; feeCop: number }
  | { covered: false; km: number };

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export function quoteDelivery(to: { lat: number; lng: number }): DeliveryQuote {
  const km = Math.round(haversineKm(STORE_LOCATION, to) * ROAD_FACTOR * 10) / 10;
  const band = FEE_BANDS.find((b) => km <= b.maxKm);
  return band ? { covered: true, km, feeCop: band.feeCop } : { covered: false, km };
}
