import { describe, it, expect, beforeEach } from "vitest";
import {
  deliveryResumeText, effectiveCourier, hydrateSettings, onSettingsChange, resetSettings,
  setCourier, snapshotSettings,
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

  it("the courier of the day overrides the configured one, and can be nobody", () => {
    expect(effectiveCourier("57111")).toBe("57111");
    setCourier("573001234567");
    expect(effectiveCourier("57111")).toBe("573001234567");
    setCourier(null);
    expect(effectiveCourier("57111")).toBeUndefined();
  });

  it("the courier of the day expires at midnight, leaving nobody assigned", () => {
    setCourier("573001234567", at(18));
    expect(effectiveCourier("57111", at(23, 59))).toBe("573001234567");
    expect(effectiveCourier("57111", new Date(2026, 11, 17, 0, 0))).toBeUndefined();
    expect(effectiveCourier("57111", new Date(2026, 11, 17, 17, 0))).toBeUndefined();
  });

  it("a courier assigned after midnight lasts until the next midnight", () => {
    setCourier("573001234567", new Date(2026, 11, 17, 0, 30));
    expect(effectiveCourier(undefined, new Date(2026, 11, 17, 23, 0))).toBe("573001234567");
    expect(effectiveCourier(undefined, new Date(2026, 11, 18, 0, 0))).toBeUndefined();
  });

  it("tells the persistence hook about every change and restores from a snapshot", () => {
    const saved: unknown[] = [];
    onSettingsChange((s) => saved.push(s));
    setDeliveryEnabled(false, at(22));
    setBotEnabled(false);
    setCourier("573001234567");
    expect(saved).toHaveLength(3);
    const snapshot = JSON.parse(JSON.stringify(snapshotSettings()));
    resetSettings();
    expect(isBotEnabled()).toBe(true);
    hydrateSettings(snapshot);
    expect(isBotEnabled()).toBe(false);
    expect(isDeliveryEnabled(at(21))).toBe(false);
    expect(effectiveCourier("57111")).toBe("573001234567");
  });

  it("ignores a broken snapshot", () => {
    hydrateSettings({ deliveryEnabled: "nope", courier: 5 } as any);
    expect(isDeliveryEnabled(at(20))).toBe(true);
    expect(effectiveCourier("57111")).toBe("57111");
  });
});
