/**
 * Switches staff changes from the chat during service ("domicilio off", "bot off", "domiciliario ...").
 * Kept in memory for speed and mirrored to the database through the change hook, so a restart
 * or a deploy does not silently undo what staff decided.
 */
export interface RuntimeSettings {
  deliveryEnabled: boolean;
  /** Epoch ms when delivery comes back by itself; null = until staff says "domicilio on". */
  deliveryResumeAt: number | null;
  /** Epoch ms (next midnight): "domicilio off" is a decision for today only. */
  deliveryOffExpiresAt?: number | null;
  botEnabled: boolean;
  /** Orders go to the point of sale only while this is true ("sistema on"). Off until staff turns it on; kept across restarts. */
  posEnabled?: boolean;
  /** undefined = the configured courier, null = nobody today, list = today's couriers (one or several). */
  couriers?: string[] | null;
  /** Epoch ms (next midnight) when today's courier stops being the courier. */
  courierUntil?: number | null;
  /** Admins added for today on top of the fixed ones (busy days need more hands). */
  extraStaff?: string[];
  /** Epoch ms (next midnight) when today's extra admins stop being admins. */
  extraStaffUntil?: number | null;
  /** Product ids that ran out today. */
  soldOut?: string[];
  /** Epoch ms (next midnight): tomorrow the kitchen is stocked again. */
  soldOutUntil?: number | null;
  /** Products running late today: id → extra minutes (0 = late, time unknown). Same midnight as soldOut. */
  delayed?: Record<string, number>;
  /** Minutes staff says an order is taking tonight, so the bot can answer "¿cuánto falta?" itself. */
  waitMinutes?: number | null;
  /** Epoch ms (next midnight) when tonight's estimate stops being valid. */
  waitUntil?: number | null;
  /** Sector fees set from the chat: overrides of the built-in sectors and sectors added later. Kept until changed. */
  zoneFees?: Record<string, number>;
  /** Sectors that stop having delivery every night from a given time: sector → minutes of the day (Colombia). Kept until changed. */
  zoneCloseAt?: Record<string, number>;
  /** Places the couriers skip at night, and from when (minutes of the day). Unset = the built-in list and hours. */
  nightPlaces?: string[];
  nightWeekday?: number;
  nightWeekend?: number;
  /** Sectors with no delivery today (rain: the bikes cannot get up there). */
  zonesOff?: string[];
  /** Epoch ms (next midnight) when today's closed sectors open again. */
  zonesOffUntil?: number | null;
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
  if (typeof r.deliveryOffExpiresAt === "number") next.deliveryOffExpiresAt = r.deliveryOffExpiresAt;
  if (typeof r.botEnabled === "boolean") next.botEnabled = r.botEnabled;
  if (typeof r.posEnabled === "boolean") next.posEnabled = r.posEnabled;
  if (r.couriers === null) next.couriers = null;
  else if (Array.isArray(r.couriers) && r.couriers.every((c) => typeof c === "string")) next.couriers = r.couriers as string[];
  // Snapshots written before several couriers were supported.
  else if (typeof r.courier === "string") next.couriers = [r.courier];
  if (typeof r.courierUntil === "number") next.courierUntil = r.courierUntil;
  if (Array.isArray(r.extraStaff) && r.extraStaff.every((c) => typeof c === "string")) next.extraStaff = r.extraStaff as string[];
  if (typeof r.extraStaffUntil === "number") next.extraStaffUntil = r.extraStaffUntil;
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((c) => typeof c === "string");
  if (strings(r.soldOut)) next.soldOut = r.soldOut;
  if (typeof r.soldOutUntil === "number") next.soldOutUntil = r.soldOutUntil;
  if (r.zoneFees && typeof r.zoneFees === "object" && Object.values(r.zoneFees).every((v) => typeof v === "number")) {
    next.zoneFees = r.zoneFees as Record<string, number>;
  }
  if (strings(r.zonesOff)) next.zonesOff = r.zonesOff;
  if (strings(r.nightPlaces)) next.nightPlaces = r.nightPlaces;
  if (typeof r.nightWeekday === "number") next.nightWeekday = r.nightWeekday;
  if (typeof r.nightWeekend === "number") next.nightWeekend = r.nightWeekend;
  if (r.zoneCloseAt && typeof r.zoneCloseAt === "object" && Object.values(r.zoneCloseAt).every((v) => typeof v === "number")) {
    next.zoneCloseAt = r.zoneCloseAt as Record<string, number>;
  }
  if (typeof r.waitMinutes === "number") next.waitMinutes = r.waitMinutes;
  if (typeof r.waitUntil === "number") next.waitUntil = r.waitUntil;
  if (r.delayed && typeof r.delayed === "object" && Object.values(r.delayed).every((v) => typeof v === "number")) {
    next.delayed = r.delayed as Record<string, number>;
  }
  if (typeof r.zonesOffUntil === "number") next.zonesOffUntil = r.zonesOffUntil;
  state = next;
}

export function resetSettings(): void {
  state = defaults();
}

export function deliveryEnabledAt(now: Date): boolean {
  if (state.deliveryEnabled) return true;
  if (state.deliveryOffExpiresAt && now.getTime() >= state.deliveryOffExpiresAt) return true;
  return state.deliveryResumeAt !== null && now.getTime() >= state.deliveryResumeAt;
}

export function setDelivery(on: boolean, resumeAt?: Date, now: Date = new Date()): void {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  update({
    deliveryEnabled: on,
    deliveryResumeAt: !on && resumeAt ? resumeAt.getTime() : null,
    deliveryOffExpiresAt: on ? null : midnight.getTime(),
  });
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

export function posEnabled(): boolean {
  return state.posEnabled === true;
}

export function setPos(on: boolean): void {
  update({ posEnabled: on });
}

export function setBot(on: boolean): void {
  update({ botEnabled: on });
}

/** Today's courier is only today's: the assignment ends at midnight (owner, Dec 2026). */
export function setCouriers(phones: string[] | null, now: Date = new Date()): void {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const list = phones && phones.length ? [...new Set(phones)] : null;
  update({ couriers: list, courierUntil: list ? midnight.getTime() : null });
}

/** Everyone delivering right now. Several couriers can be on shift at the same time. */
export function effectiveCouriers(configured?: string, now: Date = new Date()): string[] {
  if (state.couriers === undefined) return configured ? [configured] : [];
  // Expired: nobody, rather than yesterday's couriers or a stale default.
  if (state.couriers && state.courierUntil && now.getTime() >= state.courierUntil) return [];
  return state.couriers ?? [];
}

/** Today's extra admins; empty once midnight passes. */
export function extraStaff(now: Date = new Date()): string[] {
  if (!state.extraStaff || !state.extraStaffUntil || now.getTime() >= state.extraStaffUntil) return [];
  return state.extraStaff;
}

export function addStaff(phones: string[], now: Date = new Date()): void {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  update({ extraStaff: [...new Set([...extraStaff(now), ...phones])], extraStaffUntil: midnight.getTime() });
}

export function removeStaff(phones: string[], now: Date = new Date()): void {
  update({ extraStaff: extraStaff(now).filter((p) => !phones.includes(p)) });
}

/** Fixed admins plus today's extras: everyone who gets orders and can run commands right now. */
export function effectiveStaff(configured: string[], now: Date = new Date()): string[] {
  return [...new Set([...configured, ...extraStaff(now)])];
}

const nextMidnight = (now: Date): number => {
  const d = new Date(now);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
};

/** Product ids that ran out today; empty once midnight passes. */
export function soldOut(now: Date = new Date()): string[] {
  if (!state.soldOut || !state.soldOutUntil || now.getTime() >= state.soldOutUntil) return [];
  return state.soldOut;
}

export function setSoldOut(ids: string[], out: boolean, now: Date = new Date()): void {
  const current = soldOut(now);
  const list = out ? [...new Set([...current, ...ids])] : current.filter((id) => !ids.includes(id));
  update({ soldOut: list, delayed: delayed(now), soldOutUntil: nextMidnight(now) });
}

/** Products running late today; empty once midnight passes. */
export function delayed(now: Date = new Date()): Record<string, number> {
  if (!state.delayed || !state.soldOutUntil || now.getTime() >= state.soldOutUntil) return {};
  return state.delayed;
}

export function setDelayed(ids: string[], minutes: number | null, now: Date = new Date()): void {
  const next = { ...delayed(now) };
  for (const id of ids) {
    if (minutes === null) delete next[id];
    else next[id] = minutes;
  }
  // Shares the midnight of the sold-out list: both describe today's kitchen.
  update({ delayed: next, soldOut: soldOut(now), soldOutUntil: nextMidnight(now) });
}

/** Tonight's estimated wait in minutes, or null when staff has not given one. */
export function waitMinutes(now: Date = new Date()): number | null {
  if (!state.waitMinutes || !state.waitUntil || now.getTime() >= state.waitUntil) return null;
  return state.waitMinutes;
}

export function setWaitMinutes(minutes: number | null, now: Date = new Date()): void {
  update({ waitMinutes: minutes, waitUntil: minutes ? nextMidnight(now) : null });
}

export function zoneFees(): Record<string, number> {
  return state.zoneFees ?? {};
}

export function setZoneFee(name: string, feeCop: number): void {
  update({ zoneFees: { ...zoneFees(), [name]: feeCop } });
}

/** Sectors closed today; empty once midnight passes. */
export function zonesOff(now: Date = new Date()): string[] {
  if (!state.zonesOff || !state.zonesOffUntil || now.getTime() >= state.zonesOffUntil) return [];
  return state.zonesOff;
}

export function nightRule(): { places?: string[]; weekday?: number; weekend?: number } {
  return { places: state.nightPlaces, weekday: state.nightWeekday, weekend: state.nightWeekend };
}

export function setNightRule(patch: { places?: string[]; weekday?: number; weekend?: number }): void {
  update({
    ...(patch.places ? { nightPlaces: patch.places } : {}),
    ...(patch.weekday !== undefined ? { nightWeekday: patch.weekday } : {}),
    ...(patch.weekend !== undefined ? { nightWeekend: patch.weekend } : {}),
  });
}

export function zoneCloseAt(): Record<string, number> {
  return state.zoneCloseAt ?? {};
}

/** `minutes` = minutes of the day from which the sector has no delivery; null removes the rule. */
export function setZoneCloseAt(name: string, minutes: number | null): void {
  const next = { ...zoneCloseAt() };
  // -1 = never: it also switches off a place's built-in night hour.
  next[name] = minutes === null ? -1 : minutes;
  update({ zoneCloseAt: next });
}

export function setZoneOff(name: string, off: boolean, now: Date = new Date()): void {
  const current = zonesOff(now);
  update({ zonesOff: off ? [...new Set([...current, name])] : current.filter((z) => z !== name), zonesOffUntil: nextMidnight(now) });
}
