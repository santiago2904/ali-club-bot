/**
 * WhatsApp only delivers free-form messages (the order card) to someone who wrote in the last 24 h.
 * The API accepts the card anyway and Meta drops it later (error 131047), so nothing fails where we
 * could fall back: we have to know the window ourselves. Unknown (e.g. after a restart) = closed,
 * because the template always arrives.
 */
const WINDOW_MS = 23 * 60 * 60 * 1000; // one hour of margin
const lastInbound = new Map<string, number>();

export function noteStaffInbound(phone: string, now: Date = new Date()): void {
  lastInbound.set(phone, now.getTime());
}

export function staffWindowOpen(phone: string, now: Date = new Date()): boolean {
  const at = lastInbound.get(phone);
  return at !== undefined && now.getTime() - at < WINDOW_MS;
}

export function resetStaffWindow(): void {
  lastInbound.clear();
}
