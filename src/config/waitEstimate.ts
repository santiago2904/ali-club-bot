import { waitMinutes } from "./runtimeSettings";

// The road after the kitchen: the admin asked to tell customers about 20 minutes over the kitchen's time (28 Dec 2026).
const DELIVERY_EXTRA_MIN = 20;
// The point of sale's kitchen time is refreshed every few minutes; older than this it is not said.
const FRESH_MS = 15 * 60_000;

let kitchen: { minutes: number; at: number } | null = null;

/** The kitchen's typical time right now, as the point of sale reports it. null = unknown, say nothing. */
export function setKitchenMinutes(minutes: number | null, now: Date = new Date()): void {
  kitchen = minutes && minutes > 0 ? { minutes: Math.round(minutes), at: now.getTime() } : null;
}

export interface WaitEstimate {
  /** Minutes to tell a customer who picks up. */
  pickup: number;
  /** Minutes to tell a customer who gets it delivered. */
  delivery: number;
  source: "staff" | "kitchen";
}

/** What to tell a customer who asks how long: staff's own number ("tiempo 40") wins over the kitchen's. */
export function waitEstimate(now: Date = new Date()): WaitEstimate | null {
  const staff = waitMinutes(now);
  if (staff) return { pickup: staff, delivery: staff, source: "staff" };
  if (!kitchen || now.getTime() - kitchen.at > FRESH_MS) return null;
  return { pickup: kitchen.minutes, delivery: kitchen.minutes + DELIVERY_EXTRA_MIN, source: "kitchen" };
}
