/**
 * Switches staff changes from the chat during service ("domicilio off", "bot off", "domiciliario ...").
 * Kept in memory for speed and mirrored to the database through the change hook, so a restart
 * or a deploy does not silently undo what staff decided.
 */
export interface RuntimeSettings {
  deliveryEnabled: boolean;
  /** Epoch ms when delivery comes back by itself; null = until staff says "domicilio on". */
  deliveryResumeAt: number | null;
  botEnabled: boolean;
  /** undefined = the configured courier, null = nobody today, string = today's courier. */
  courier?: string | null;
}

const defaults = (): RuntimeSettings => ({ deliveryEnabled: true, deliveryResumeAt: null, botEnabled: true });

let state: RuntimeSettings = defaults();
let hook: ((s: RuntimeSettings) => void) | null = null;

export function onSettingsChange(cb: ((s: RuntimeSettings) => void) | null): void {
  hook = cb;
}

export function snapshotSettings(): RuntimeSettings {
  return { ...state };
}

function update(patch: Partial<RuntimeSettings>): void {
  state = { ...state, ...patch };
  hook?.(snapshotSettings());
}

/** Restores a stored snapshot, field by field, ignoring anything malformed. */
export function hydrateSettings(raw: unknown): void {
  const r = (raw ?? {}) as Record<string, unknown>;
  const next = defaults();
  if (typeof r.deliveryEnabled === "boolean") next.deliveryEnabled = r.deliveryEnabled;
  if (typeof r.deliveryResumeAt === "number") next.deliveryResumeAt = r.deliveryResumeAt;
  if (typeof r.botEnabled === "boolean") next.botEnabled = r.botEnabled;
  if (typeof r.courier === "string" || r.courier === null) next.courier = r.courier;
  state = next;
}

export function resetSettings(): void {
  state = defaults();
}

export function deliveryEnabledAt(now: Date): boolean {
  if (state.deliveryEnabled) return true;
  return state.deliveryResumeAt !== null && now.getTime() >= state.deliveryResumeAt;
}

export function setDelivery(on: boolean, resumeAt?: Date): void {
  update({ deliveryEnabled: on, deliveryResumeAt: !on && resumeAt ? resumeAt.getTime() : null });
}

const clock = (d: Date): string => {
  const h = d.getHours();
  return `${h % 12 === 0 ? 12 : h % 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "a.m." : "p.m."}`;
};

/** "10:00 p.m." while delivery is off with a known return hour; null otherwise. */
export function deliveryResumeText(now: Date): string | null {
  if (deliveryEnabledAt(now) || state.deliveryResumeAt === null) return null;
  return clock(new Date(state.deliveryResumeAt));
}

export function botEnabled(): boolean {
  return state.botEnabled;
}

export function setBot(on: boolean): void {
  update({ botEnabled: on });
}

export function setCourier(phone: string | null): void {
  update({ courier: phone });
}

export function effectiveCourier(configured?: string): string | undefined {
  if (state.courier === undefined) return configured;
  return state.courier ?? undefined;
}
