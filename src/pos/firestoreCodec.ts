// The point of sale is a Firestore database: its REST API wants every value wrapped with its type.

export type FsValue = Record<string, unknown>;

export function toFirestore(v: unknown): FsValue {
  if (v === null || v === undefined) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFirestore) } };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "object") {
    const fields: Record<string, FsValue> = {};
    for (const [k, val] of Object.entries(v as object)) fields[k] = toFirestore(val);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

export function fromFirestore(v: any): any {
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values ?? []).map(fromFirestore);
  if ("mapValue" in v) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v.mapValue.fields ?? {})) out[k] = fromFirestore(val);
    return out;
  }
  return null;
}

/** A Firestore document as a plain object, with its id (the last part of its name). */
export function docToObject<T = Record<string, unknown>>(d: { name: string; fields?: Record<string, FsValue> }): T & { id: string } {
  return { id: d.name.split("/").pop() as string, ...fromFirestore({ mapValue: { fields: d.fields ?? {} } }) };
}
