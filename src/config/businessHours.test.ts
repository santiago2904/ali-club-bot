import { describe, it, expect } from "vitest";
import { isOpen, hoursText } from "./businessHours";

describe("businessHours", () => {
  it("is open at 19:00 and closed at 04:00", () => {
    const open = new Date(2026, 6, 9, 19, 0);
    const closed = new Date(2026, 6, 9, 4, 0);
    expect(isOpen(open)).toBe(true);
    expect(isOpen(closed)).toBe(false);
  });

  it("opens at 4:30 p.m. and closes at 11:10 p.m.", () => {
    const at = (h: number, m: number) => isOpen(new Date(2026, 11, 16, h, m));
    expect(at(16, 29)).toBe(false);
    expect(at(16, 30)).toBe(true);
    expect(at(23, 9)).toBe(true);
    expect(at(23, 10)).toBe(false);
    expect(at(12, 0)).toBe(false);
    expect(hoursText()).toContain("4:30 p.m.");
    expect(hoursText()).toContain("11:10 p.m.");
  });

  it("exposes a Spanish hours description", () => {
    expect(hoursText()).toMatch(/\d/);
  });
});
