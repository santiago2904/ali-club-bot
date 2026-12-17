import { describe, it, expect } from "vitest";
import { buildSystemPrompt } from "./prompt";

describe("buildSystemPrompt", () => {
  it("is in Spanish and forbids inventing data", () => {
    const p = buildSystemPrompt();
    expect(p).toMatch(/alitas/i);
    expect(p).toMatch(/nunca inventes/i);
    expect(p).toMatch(/herramientas/i);
  });

  it("offers the real sauce lists and allows combining them", () => {
    const p = buildSystemPrompt();
    for (const s of ["miel mostaza", "picante", "rosada", "tártara", "piña", "maíz"]) expect(p).toContain(s);
    expect(p).toMatch(/todas/i);
  });

  it("speaks as the restaurant itself and escalates instead of sending the customer elsewhere", () => {
    const p = buildSystemPrompt();
    expect(p).toContain("escalate_to_staff");
    expect(p).toMatch(/ERES el local/);
    expect(p).toMatch(/NUNCA le digas al cliente que llame o escriba/);
  });

  it("sends the WhatsApp catalog for the menu and asks about cart products it cannot name", () => {
    const p = buildSystemPrompt();
    expect(p).toContain("send_catalog");
    expect(p).toMatch(/get_menu/);
    expect(p).toMatch(/Producto del catálogo/);
  });

  it("lists the fixed-fee sectors", () => {
    const p = buildSystemPrompt();
    expect(p).toContain("set_delivery_zone");
    expect(p).toContain("Belencito Corazón");
    expect(p).toContain("Rancho Lata");
  });

  it("knows 'me regala' means 'véndame' and never sends the customer to tell the team", () => {
    const p = buildSystemPrompt();
    expect(p).toMatch(/me regalas?/i);
    expect(p).toMatch(/NUNCA respondas que no puedes regalar/);
    expect(p).toMatch(/billar|negocio|sitio/i);
  });

  it("can tell the customer where the shop is", () => {
    const p = buildSystemPrompt();
    expect(p).toContain("20 de Julio");
    expect(p).toContain("https://maps.app.goo.gl/fa5jJp7zReqm4swb8");
    expect(p).toContain("Cra. 109 #39-28");
  });

  it("teaches how customers really order sauces: bathed, on the side, and by portions", () => {
    const p = buildSystemPrompt();
    expect(p).toMatch(/bañadas/i);
    expect(p).toMatch(/aparte/i);
    expect(p).toMatch(/sin salsa/i);
  });
});
