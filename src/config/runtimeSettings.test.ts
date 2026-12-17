import { describe, it, expect, beforeEach } from "vitest";
import {
  deliveryResumeText, effectiveCouriers, effectiveStaff, addStaff, removeStaff, hydrateSettings, onSettingsChange, resetSettings,
  setCouriers, snapshotSettings,
} from "./runtimeSettings";
import { isDeliveryEnabled, setDeliveryEnabled } from "./delivery";
import { isBotEnabled, setBotEnabled } from "../bot/botPause";

const at = (h: number, m = 0) => new Date(2026, 11, 16, h, m);

describe("runtime settings", () => {
  beforeEach(() => {
    resetSettings();
    onSettingsChange(null);
  });

  it("delivery switched off until an hour comes back on by itself", () => {
    setDeliveryEnabled(false, at(22));
    expect(isDeliveryEnabled(at(21, 59))).toBe(false);
    expect(deliveryResumeText(at(21, 59))).toBe("10:00 p.m.");
    expect(isDeliveryEnabled(at(22))).toBe(true);
    expect(deliveryResumeText(at(22, 1))).toBeNull();
  });

  it("delivery switched off with no hour stays off", () => {
    setDeliveryEnabled(false);
    expect(isDeliveryEnabled(at(23))).toBe(false);
    expect(deliveryResumeText(at(23))).toBeNull();
  });

  it("delivery switched off with no hour is only for today: it comes back at midnight", () => {
    setDeliveryEnabled(false, undefined, at(19, 25));
    expect(isDeliveryEnabled(at(23, 59))).toBe(false);
    expect(deliveryResumeText(at(23))).toBeNull();
    expect(isDeliveryEnabled(new Date(2026, 11, 17, 16, 30))).toBe(true);
  });

  it("the courier of the day overrides the configured one, and can be nobody", () => {
    expect(effectiveCouriers("57111")).toEqual(["57111"]);
    setCouriers(["573001234567"]);
    expect(effectiveCouriers("57111")).toEqual(["573001234567"]);
    setCouriers(null);
    expect(effectiveCouriers("57111")).toEqual([]);
  });

  it("the courier of the day expires at midnight, leaving nobody assigned", () => {
    setCouriers(["573001234567"], at(18));
    expect(effectiveCouriers("57111", at(23, 59))).toEqual(["573001234567"]);
    expect(effectiveCouriers("57111", new Date(2026, 11, 17, 0, 0))).toEqual([]);
    expect(effectiveCouriers("57111", new Date(2026, 11, 17, 17, 0))).toEqual([]);
  });

  it("a courier assigned after midnight lasts until the next midnight", () => {
    setCouriers(["573001234567"], new Date(2026, 11, 17, 0, 30));
    expect(effectiveCouriers(undefined, new Date(2026, 11, 17, 23, 0))).toEqual(["573001234567"]);
    expect(effectiveCouriers(undefined, new Date(2026, 11, 18, 0, 0))).toEqual([]);
  });

  it("tells the persistence hook about every change and restores from a snapshot", () => {
    const saved: unknown[] = [];
    onSettingsChange((s) => saved.push(s));
    setDeliveryEnabled(false, at(22));
    setBotEnabled(false);
    setCouriers(["573001234567"]);
    expect(saved).toHaveLength(3);
    const snapshot = JSON.parse(JSON.stringify(snapshotSettings()));
    resetSettings();
    expect(isBotEnabled()).toBe(true);
    hydrateSettings(snapshot);
    expect(isBotEnabled()).toBe(false);
    expect(isDeliveryEnabled(at(21))).toBe(false);
    expect(effectiveCouriers("57111")).toEqual(["573001234567"]);
  });

  it("ignores a broken snapshot", () => {
    hydrateSettings({ deliveryEnabled: "nope", couriers: 5 } as any);
    expect(isDeliveryEnabled(at(20))).toBe(true);
    expect(effectiveCouriers("57111")).toEqual(["57111"]);
  });

  it("extra admins of the day join the fixed ones until midnight, and survive a restart", () => {
    expect(effectiveStaff(["57111"], at(18))).toEqual(["57111"]);
    addStaff(["573101234567", "57111"], at(18));
    addStaff(["573001234567"], at(19));
    expect(effectiveStaff(["57111"], at(23, 59))).toEqual(["57111", "573101234567", "573001234567"]);
    const snapshot = JSON.parse(JSON.stringify(snapshotSettings()));
    resetSettings();
    hydrateSettings(snapshot);
    expect(effectiveStaff(["57111"], at(20))).toHaveLength(3);
    removeStaff(["573001234567"], at(20));
    expect(effectiveStaff(["57111"], at(20))).toEqual(["57111", "573101234567"]);
    expect(effectiveStaff(["57111"], new Date(2026, 11, 17, 0, 0))).toEqual(["57111"]);
  });

  it("an admin added the next day does not bring back yesterday's", () => {
    addStaff(["573101234567"], at(18));
    addStaff(["573001234567"], new Date(2026, 11, 17, 17, 0));
    expect(effectiveStaff([], new Date(2026, 11, 17, 18, 0))).toEqual(["573001234567"]);
  });
});
