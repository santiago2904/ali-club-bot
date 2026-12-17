import { deliveryEnabledAt, setDelivery } from "./runtimeSettings";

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
  { name: "Viaducto", feeCop: 7000, hint: "principio o final" },
  { name: "4 Esquinas", feeCop: 7000 },
  { name: "Pedro J", feeCop: 7000 },
  { name: "Altos de San Juan", feeCop: 7000 },
  { name: "Tierra Paraíso", feeCop: 7000 },
  { name: "San Javier", feeCop: 7000 },
  { name: "Socorro", feeCop: 7000 },
  { name: "Santa Mónica", feeCop: 7000 },
  { name: "Belencito Corazón", feeCop: 9000 },
];

const FIXED_ZONE_PREFIX = "Sector ";

export function fixedZoneFee(name: string): number | undefined {
  return FIXED_ZONES.find((z) => z.name === name)?.feeCop;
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
