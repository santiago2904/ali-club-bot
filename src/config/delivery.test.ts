import { describe, it, expect } from "vitest";
import { FIXED_ZONES, findZone, fixedZoneFee, haversineKm, quoteDelivery, STORE_LOCATION } from "./delivery";

describe("delivery", () => {
  it("haversineKm is ~1.11 km per 0.01° of latitude", () => {
    const km = haversineKm({ lat: 6.25, lng: -75.6 }, { lat: 6.26, lng: -75.6 });
    expect(km).toBeCloseTo(1.11, 1);
  });

  it("quotes the first band for a nearby address", () => {
    const q = quoteDelivery({ lat: STORE_LOCATION.lat + 0.005, lng: STORE_LOCATION.lng });
    expect(q).toEqual({ covered: true, km: 0.8, feeCop: 4000 });
  });

  it("applies the road factor before picking a band", () => {
    // ~1.4 km straight line → ~2.0 km by road → $6.000 band
    const q = quoteDelivery({ lat: STORE_LOCATION.lat + 0.013, lng: STORE_LOCATION.lng });
    expect(q).toMatchObject({ covered: true, feeCop: 6000 });
  });

  it("covers at most 2.5 km by road", () => {
    // ~2.2 km straight line → ~3.1 km by road: out of coverage
    const q = quoteDelivery({ lat: STORE_LOCATION.lat + 0.02, lng: STORE_LOCATION.lng });
    expect(q.covered).toBe(false);
  });

  it("knows the sectors with a fixed fee", () => {
    expect(fixedZoneFee("Filo")).toBe(4000);
    expect(fixedZoneFee("Belencito Corazón")).toBe(9000);
    expect(fixedZoneFee("Salado")).toBe(6000);
    expect(fixedZoneFee("Santa Mónica")).toBe(7000);
    expect(fixedZoneFee("Laureles")).toBeUndefined();
    expect(fixedZoneFee("Pandora")).toBe(5000);
    expect(FIXED_ZONES.length).toBe(29);
    expect(findZone("la cancha del salado")?.feeCop).toBe(4000);
    expect(findZone("cancha del salado")?.name).toBe("Cancha del Salado");
    expect(findZone("el salado")?.feeCop).toBe(6000);
    expect(findZone("por la iglesia del salado")?.feeCop).toBe(5000);
    expect(findZone("salado")?.feeCop).toBe(6000);
    expect(findZone("el reversadero del depósito")?.name).toBe("Reversadero del Depósito");
    expect(findZone("en el deposito")?.feeCop).toBe(6000);
    expect(findZone("recuerditos")?.feeCop).toBe(2000);
  });

  it("rejects addresses beyond the last band", () => {
    // ~El Poblado, far from San Javier (Laureles is also out per the business)
    const q = quoteDelivery({ lat: 6.2087, lng: -75.5674 });
    expect(q.covered).toBe(false);
  });
});
