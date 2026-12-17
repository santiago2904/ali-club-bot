import { describe, it, expect } from "vitest";
import { FakeWhatsAppClient } from "./client";

import { contactLabel, destination } from "./client";

describe("addressing customers", () => {
  it("sends to a phone with `to` and to a business-scoped user id with `recipient`", () => {
    expect(destination("573001112233")).toEqual({ to: "573001112233" });
    expect(destination("CO.1746011063592772")).toEqual({ recipient: "CO.1746011063592772" });
  });

  it("labels a customer for staff", () => {
    expect(contactLabel("573001112233")).toBe("+573001112233");
    expect(contactLabel("CO.1746011063592772")).toContain("sin número visible");
  });
});

describe("FakeWhatsAppClient", () => {
  it("records sent text and images", async () => {
    const wa = new FakeWhatsAppClient();
    await wa.sendText("57300", "hola");
    await wa.sendImage("57300", "/qr.png", "Escanea");
    expect(wa.sent).toEqual([
      { to: "57300", kind: "text", text: "hola" },
      { to: "57300", kind: "image", imagePath: "/qr.png", caption: "Escanea" },
    ]);
  });

  it("downloadMedia returns bytes and ext", async () => {
    const wa = new FakeWhatsAppClient();
    const { bytes, ext } = await wa.downloadMedia("media-9");
    expect(bytes.length).toBeGreaterThan(0);
    expect(ext).toBe("jpg");
  });
});
