import { describe, it, expect } from "vitest";
import { buildSystemPrompt } from "./prompt";

describe("buildSystemPrompt", () => {
  it("is in Spanish and forbids inventing data", () => {
    const p = buildSystemPrompt();
    expect(p).toMatch(/alitas/i);
    expect(p).toMatch(/nunca inventes/i);
    expect(p).toMatch(/herramientas/i);
  });

  it("teaches how customers really order sauces: bathed, on the side, and by portions", () => {
    const p = buildSystemPrompt();
    expect(p).toMatch(/bañadas/i);
    expect(p).toMatch(/aparte/i);
    expect(p).toMatch(/sin salsa/i);
  });
});
