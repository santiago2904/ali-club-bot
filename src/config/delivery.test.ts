import { StaffController } from "../staff/control";
import { FakeWhatsAppClient } from "../whatsapp/client";
import { OrderService } from "../orders/orderService";
import { MemoryOrderRepository } from "../orders/memoryOrderRepository";
import { closedPlaces, fixedZones } from "./delivery";
import { resetSettings, setWaitMinutes, setZoneCloseAt } from "./runtimeSettings";
import { setKitchenMinutes, waitEstimate } from "./waitEstimate";
import { parseStaffCommand } from "../staff/control";
import { buildSystemPrompt } from "../agent/prompt";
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

describe("sectors that close at night and the time told to customers", () => {
  it("closes a sector every night from the hour staff set, until the next day's service", () => {
    resetSettings();
    expect(parseStaffCommand("sector pandora cierra 9pm")).toEqual({ action: "zone", op: "close", name: "pandora", closesAt: 21 * 60 });
    expect(parseStaffCommand("sector pandora cierra a las 9:30")).toMatchObject({ closesAt: 21 * 60 + 30 });
    expect(parseStaffCommand("sector pandora cierra nunca")).toMatchObject({ closesAt: null });
    setZoneCloseAt("Pandora", 21 * 60);
    const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 29, h + 5, m));
    const off = (d: Date) => fixedZones(d).find((z) => z.name === "Pandora")?.off;
    expect(off(at(20, 59))).toBe(false);
    expect(off(at(21))).toBe(true);
    expect(off(at(25))).toBe(true); // 1 a.m.
    expect(off(at(17))).toBe(false);
    setZoneCloseAt("Pandora", null);
    expect(off(at(22))).toBe(false);
  });

  it("does not go to Nariño, Santa Mónica or Santa Lucía at night: from 7:30 p.m. on weekdays, 7:00 p.m. on weekends", () => {
    resetSettings();
    // 29 Dec 2026 is a Tuesday, 2 Jan 2027 a Saturday (Colombia time = UTC-5).
    const tue = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 29, h + 5, m));
    const sat = (h: number, m = 0) => new Date(Date.UTC(2027, 0, 2, h + 5, m));
    expect(closedPlaces(tue(19, 29))).toEqual([]);
    expect(closedPlaces(tue(19, 30))).toEqual(["Nariño", "Santa Mónica", "Santa Lucía"]);
    expect(closedPlaces(sat(19, 0))).toEqual(["Nariño", "Santa Mónica", "Santa Lucía"]);
    expect(closedPlaces(sat(18, 59))).toEqual([]);
    // Friday counts as weekend (owner, 29 Dec 2026): 1 Jan 2027 is a Friday.
    expect(closedPlaces(new Date(Date.UTC(2027, 0, 1, 19 + 5, 0)))).toHaveLength(3);
    expect(closedPlaces(new Date(Date.UTC(2026, 11, 31, 19 + 5, 0)))).toEqual([]);
    expect(closedPlaces(tue(25))).toHaveLength(3); // 1 a.m., same night
    expect(findZone("nariño", tue(20))?.off).toBe(true);
    expect(buildSystemPrompt(tue(20))).toContain("HOY NO HAY DOMICILIO a: Nariño, Santa Mónica, Santa Lucía");
    // Staff can move one of them, or switch its night hour off.
    setZoneCloseAt("Nariño", 21 * 60);
    expect(closedPlaces(tue(20))).toEqual(["Santa Mónica", "Santa Lucía"]);
    setZoneCloseAt("Santa Mónica", null);
    expect(closedPlaces(tue(20))).toEqual(["Santa Lucía"]);
    resetSettings();
  });

  it("lets staff change the night list and both hours from the chat", async () => {
    resetSettings();
    const tue = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 29, h + 5, m));
    const wa = new FakeWhatsAppClient();
    const staff = new StaffController(new OrderService(new MemoryOrderRepository()), wa, { now: () => tue(20) } as any);
    await staff.handle("noche agregar pandora", "573000000001");
    await staff.handle("noche quitar santa lucia", "573000000001");
    expect(closedPlaces(tue(20))).toEqual(["Pandora", "Nariño", "Santa Mónica"]);
    await staff.handle("noche semana 9pm", "573000000001");
    expect(closedPlaces(tue(20))).toEqual([]);
    expect(closedPlaces(tue(21))).toHaveLength(3);
    await staff.handle("noche finde 6:30", "573000000001");
    expect(closedPlaces(new Date(Date.UTC(2027, 0, 2, 18 + 5, 30)))).toHaveLength(3);
    await staff.handle("noche", "573000000001");
    expect(wa.sent.at(-1)).toMatchObject({ text: expect.stringContaining("Lunes a jueves: desde las 9:00 p.m.") });
    resetSettings();
  });

  it("tells about 20 minutes over the kitchen's time for delivery, unless staff gave their own number", () => {
    resetSettings();
    const now = new Date();
    setKitchenMinutes(null, now);
    expect(waitEstimate(now)).toBeNull();
    setKitchenMinutes(19, now);
    expect(waitEstimate(now)).toEqual({ pickup: 19, delivery: 39, source: "kitchen" });
    expect(waitEstimate(new Date(now.getTime() + 20 * 60_000))).toBeNull();
    setWaitMinutes(50, now);
    expect(waitEstimate(now)).toMatchObject({ delivery: 50, source: "staff" });
    expect(buildSystemPrompt(now)).toContain("APROXIMADAMENTE 50 minutos");
    resetSettings();
    setKitchenMinutes(null, now);
  });
});
