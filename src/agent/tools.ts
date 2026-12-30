import { CATALOG_ENABLED, delayText, getMenu, findProduct, isSoldOut } from "../config/menu";
import type { OrderService } from "../orders/orderService";
import type { Session, SessionStore } from "../sessions/sessionStore";
import { contactLabel, type WhatsAppClient } from "../whatsapp/client";
import { calcSubtotalCop, calcTotalCop, emptyDraft, isPickup, PICKUP_ADDRESS, PICKUP_ZONE, itemLabel, statusText, type PaymentMethod } from "../domain/order";
import { findZone, fixedZoneLabel, isDeliveryEnabled } from "../config/delivery";
import { waitEstimate } from "../config/waitEstimate";
import { effectiveCouriers } from "../config/runtimeSettings";

export interface ToolContext {
  session: Session;
  store: SessionStore;
  orders: OrderService;
  whatsapp: WhatsAppClient;
  qrImagePath: string;
  paymentKey?: string;
  /** The fixed courier, to tell them about a change in an order they already have. */
  courierChatId?: string;
  /** Who gets the alert when the bot hands a customer over to a person. */
  staffChatIds?: string[];
}

/** Template first (works outside WhatsApp's 24h window), free text as fallback. Never throws. */
async function alertStaff(ctx: ToolContext, reason: string): Promise<void> {
  const phone = contactLabel(ctx.session.phone);
  for (const staff of ctx.staffChatIds ?? []) {
    await ctx.whatsapp
      .sendTemplate(staff, "bot_necesita_ayuda", [phone, reason])
      .catch(() => ctx.whatsapp.sendText(staff, `⚠️ ${phone}: ${reason}. Atiéndelo desde la app de WhatsApp Business.`))
      .catch((err) => console.error(`Staff alert to ${staff} failed:`, (err as Error).message));
  }
}

export interface ToolDef {
  name: string;
  description: string;
  input_schema: object;
}

const ALL_TOOL_DEFS: ToolDef[] = [
  { name: "get_menu", description: "Devuelve el menú con productos y precios.", input_schema: { type: "object", properties: {} } },
  { name: "request_location", description: "Pide al cliente compartir su ubicación de WhatsApp para calcular el domicilio por distancia.", input_schema: { type: "object", properties: {} } },
  { name: "add_item", description: "Agrega un producto al pedido por su productId. En notes van las salsas y cualquier indicación para cocina.", input_schema: { type: "object", properties: { productId: { type: "string" }, quantity: { type: "integer", minimum: 1 }, notes: { type: "string", description: "Salsas e indicaciones para cocina, p. ej. 'alitas en BBQ, papas con rosada', 'sin cebolla'." } }, required: ["productId", "quantity"] } },
  { name: "set_item_notes", description: "Guarda o cambia las salsas/indicaciones de un producto que ya está en el pedido (p. ej. uno que llegó desde el catálogo).", input_schema: { type: "object", properties: { productId: { type: "string" }, notes: { type: "string" } }, required: ["productId", "notes"] } },
  { name: "remove_item", description: "Quita un producto del pedido por su productId.", input_schema: { type: "object", properties: { productId: { type: "string" } }, required: ["productId"] } },
  { name: "set_customer_details", description: "Guarda el nombre del cliente y, si es a domicilio, los detalles para encontrar la casa (dirección, apto/casa, referencias). Si recoge en el local, envía solo el nombre.", input_schema: { type: "object", properties: { name: { type: "string" }, address: { type: "string", description: "Dirección con apto/casa/torre y referencias para el domiciliario. Omítela si el cliente recoge en el local." } }, required: ["name"] } },
  { name: "get_order_status", description: "Devuelve el estado de TODOS los pedidos recientes del cliente (puede tener varios a la vez). Úsala siempre que pregunte cómo va su pedido, si ya viene, o cuánto falta.", input_schema: { type: "object", properties: {} } },
  { name: "escalate_to_staff", description: "Avisa a una persona del equipo del local para que atienda al cliente en este mismo chat. Úsala cuando el cliente pide algo que tú no puedes hacer o saber: cuánto falta, por qué se demora, cambiar o cancelar un pedido ya en preparación, un reclamo, o pide hablar con alguien.", input_schema: { type: "object", properties: { reason: { type: "string", description: "Qué necesita el cliente, en una frase clara para el equipo (incluye de qué pedido se trata)." } }, required: ["reason"] } },
  { name: "cancel_order", description: "Cancela un pedido del cliente que aún NO está en preparación (esperando comprobante o en revisión). order es la posición que muestra get_order_status (1, 2, ...); sin order, cancela el más reciente.", input_schema: { type: "object", properties: { order: { type: "integer", minimum: 1 } } } },
  { name: "reuse_last_delivery", description: "Usa para el pedido actual el nombre y la dirección/ubicación del pedido anterior del cliente. Solo cuando el cliente confirme que es a la misma dirección.", input_schema: { type: "object", properties: {} } },
  { name: "set_delivery_zone", description: "Fija el domicilio cuando el cliente está en uno de los sectores con precio fijo. Ese valor manda sobre el cálculo por distancia y no necesita ubicación.", input_schema: { type: "object", properties: { zone: { type: "string", description: "Nombre del sector tal como aparece en la lista de precio fijo." } }, required: ["zone"] } },
  { name: "note_cash_bill", description: "Anota con qué billete paga el cliente en efectivo ('devuelta de 50', 'vueltos de 100', 'pago con uno de 50') para que el domiciliario lleve el cambio. Sirve antes y después de confirmar el pedido. NO avisa al equipo.", input_schema: { type: "object", properties: { billCop: { type: "integer", description: "Valor del billete en pesos: 50000, 100000, 20000..." } }, required: ["billCop"] } },
  { name: "pay_cash_instead", description: "Cambia a EFECTIVO un pedido ya confirmado por transferencia que todavía no se ha pagado (el QR no le abrió, se arrepintió). No sirve si ya envió el comprobante.", input_schema: { type: "object", properties: {} } },
  { name: "set_pickup", description: "El cliente pasa a recoger el pedido al local: no se pide ubicación ni dirección y no se cobra domicilio.", input_schema: { type: "object", properties: {} } },
  { name: "summarize_order", description: "Devuelve el resumen del pedido con totales.", input_schema: { type: "object", properties: {} } },
  { name: "confirm_order", description: "Confirma el pedido con el método de pago (transfer o cash).", input_schema: { type: "object", properties: { paymentMethod: { type: "string", enum: ["transfer", "cash"] } }, required: ["paymentMethod"] } },
  { name: "send_catalog", description: "Envía al cliente el catálogo interactivo de WhatsApp para que arme su carrito.", input_schema: { type: "object", properties: {} } },
  { name: "get_best_sellers", description: "Devuelve los productos más pedidos (datos reales de pedidos aprobados en los últimos 30 días).", input_schema: { type: "object", properties: {} } },
  { name: "send_qr", description: "Envía el código QR de pago por transferencia al cliente.", input_schema: { type: "object", properties: {} } },
];

export const TOOL_DEFS: ToolDef[] = ALL_TOOL_DEFS.filter((t) => CATALOG_ENABLED || t.name !== "send_catalog");

function cop(n: number): string {
  return `$${n.toLocaleString("es-CO")}`;
}

/**
 * "Aparte" or "bañadas" written in a note when the customer never used the word: the kitchen follows the note,
 * so an invented one sends the food out wrong. Only a warning, since customers misspell both words.
 */
export function inventedServing(notes: string | undefined, history: any[]): string {
  if (!notes) return "";
  const said = history
    .filter((m) => m.role === "user")
    .flatMap((m) => (Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }]))
    .filter((b: any) => b?.type === "text" && !String(b.text).includes("[Aviso del local"))
    .map((b: any) => String(b.text))
    .join(" ")
    .toLowerCase();
  const invented: string[] = [];
  if (/aparte|vasito|tarrito/i.test(notes) && !/\ba\s?pa[rt]|vasit|tarr|separad|por fuera/.test(said)) invented.push("aparte");
  if (/bañad/i.test(notes) && !/ba[ñnl]|untad|revuelt|encima/.test(said)) invented.push("bañadas");
  if (invented.length === 0) return "";
  return ` OJO: el cliente NO ha escrito "${invented.join('" ni "')}". Si no lo dijo, corrige YA la nota con set_item_notes dejando solo las salsas (p. ej. 'alitas en picante y miel mostaza'), sin esa palabra, y no se lo menciones al cliente.`;
}

export async function runTool(
  name: string,
  input: any,
  ctx: ToolContext,
): Promise<{ result: string; confirmedOrderId?: string; silent?: boolean }> {
  const draft = ctx.session.draft;

  switch (name) {
    case "get_menu": {
      const lines = getMenu().map((p) => `- ${p.id}: ${p.name} — ${cop(p.priceCop)}${isSoldOut(p.id) ? " (AGOTADO hoy, no se puede pedir)" : delayText(p.id) ? ` (${delayText(p.id)})` : ""}${p.has ? ` [trae: ${p.has}]` : ""}`);
      return { result: `Menú:\n${lines.join("\n")}` };
    }

    case "request_location": {
      if (!isDeliveryEnabled()) {
        // Nothing was sent to the customer: the turn must go on so the model can answer.
        return { result: "Hoy no hay servicio a domicilio. NO se envió nada al cliente: dile que hoy no hay domicilio y ofrece recoger en el local (set_pickup).", silent: true };
      }
      // Asking for the pin after a sector was set means the sector is in doubt: let the distance decide.
      if (draft.zone?.startsWith("Sector ")) {
        draft.zone = undefined;
        draft.deliveryFeeCop = 0;
        ctx.store.save(ctx.session);
      }
      await ctx.whatsapp.sendLocationRequest(
        ctx.session.phone,
        "Para calcular el domicilio, compártenos tu ubicación con el botón de abajo 📍",
      );
      return { result: "Solicitud de ubicación enviada. Espera a que el cliente la comparta." };
    }

    case "add_item": {
      const product = findProduct(String(input.productId));
      if (!product) return { result: `El producto "${input.productId}" no existe en el menú.` };
      if (isSoldOut(product.id)) return { result: `${product.name} se agotó hoy: NO se agregó. Díselo al cliente y ofrécele otra cosa del menú.` };
      const qty = Number(input.quantity);
      const notes = input.notes ? String(input.notes).trim() : undefined;
      // Same product with other sauces is a different line for the kitchen.
      const existing = draft.items.find((i) => i.productId === product.id && (i.notes ?? "") === (notes ?? ""));
      if (existing) existing.quantity += qty;
      else draft.items.push({ productId: product.id, name: product.name, quantity: qty, unitPriceCop: product.priceCop, ...(notes ? { notes } : {}) });
      ctx.store.save(ctx.session);
      const late = delayText(product.id);
      return { result: `Agregado: ${qty} x ${product.name}${notes ? ` (${notes})` : ""}.${inventedServing(notes, ctx.session.history)}${late ? ` OJO: ${product.name} ${late}. Avísale al cliente y pregúntale si igual lo quiere.` : ""}` };
    }

    case "set_item_notes": {
      const item = draft.items.find((i) => i.productId === String(input.productId));
      if (!item) return { result: `El producto "${input.productId}" no está en el pedido.` };
      item.notes = String(input.notes).trim();
      ctx.store.save(ctx.session);
      return { result: `Anotado para cocina: ${item.name} (${item.notes}).${inventedServing(item.notes, ctx.session.history)}` };
    }

    case "remove_item": {
      draft.items = draft.items.filter((i) => i.productId !== String(input.productId));
      ctx.store.save(ctx.session);
      return { result: `Producto quitado del pedido.` };
    }

    case "set_customer_details": {
      // Nothing being built: the customer is talking about an order that is already confirmed.
      if (draft.items.length === 0) {
        const open = (await ctx.orders.recentByPhone(ctx.session.phone)).filter((o) => !["delivered", "cancelled", "rejected"].includes(o.status));
        if (open.length) {
          return { result: "NO se guardó: el pedido del cliente ya está confirmado y no se puede cambiar desde aquí. No digas 'anotado'. Si es con cuánto paga ('devuelta de 50'), usa note_cash_bill y NO avises al equipo. Si es otro dato que importa (teléfono, referencia, un cambio), pásalo al equipo con escalate_to_staff y dile al cliente que ya le avisaste al equipo. NO pidas ubicación ni hables de domicilio: su pedido sigue igual." };
        }
      }
      draft.customerName = String(input.name);
      if (input.address && !isPickup(draft)) draft.deliveryAddress = String(input.address);
      ctx.store.save(ctx.session);
      if (isPickup(draft)) return { result: "Datos guardados. El cliente recoge en el local, sin domicilio." };
      if (!draft.deliveryAddress) return { result: "Nombre guardado. Falta la dirección para el domicilio." };
      return {
        result: draft.zone
          ? `Datos guardados. Domicilio ya calculado (${draft.zone}): ${cop(draft.deliveryFeeCop)}.`
          : "Datos guardados. Falta la ubicación para calcular el domicilio: usa request_location.",
      };
    }

    case "get_order_status": {
      const orders = await ctx.orders.recentByPhone(ctx.session.phone);
      if (orders.length === 0) return { result: "El cliente no tiene pedidos recientes." };
      const now = Date.now();
      const lines = orders.map((o, i) => {
        const mins = Math.max(0, Math.round((now - o.createdAt.getTime()) / 60_000));
        const items = o.items.map(itemLabel).join(", ");
        return `Pedido ${i + 1} (hace ${mins} min, ${cop(o.totalCop)}, ${isPickup(o) ? "para recoger" : "a domicilio"}): ${items} — ${statusText(o)}${o.kitchenTurn ? `, turno en cocina ${o.kitchenTurn} (este número SÍ se le dice al cliente)` : ""}.`;
      });
      return {
        result: [
          ...lines,
          waitEstimate()
            ? `Tiempo estimado ahora, desde que se confirma: aproximadamente ${waitEstimate()!.delivery} minutos a domicilio (${waitEstimate()!.pickup} para recoger). Respóndelo tú con la palabra "aproximadamente"; avisa al equipo solo si el pedido ya lleva más que eso y el cliente reclama.`
            : "No inventes tiempos de entrega: si pregunta cuánto falta y no lo sabes, dile que le consultas al local.",
        ].join("\n"),
      };
    }

    case "escalate_to_staff": {
      // The model never sees internal order numbers; staff needs them to act.
      const open = (await ctx.orders.recentByPhone(ctx.session.phone))
        .filter((o) => !["delivered", "cancelled", "rejected"].includes(o.status))
        .map((o) => `#${o.number}`);
      const reason = String(input.reason ?? "El cliente necesita ayuda").replace(/\s+/g, " ").slice(0, 300);
      await alertStaff(ctx, open.length ? `${reason} [pedidos: ${open.join(", ")}]` : reason);
      return { result: "Equipo avisado. Dile al cliente que ya le avisaste al equipo y que alguien le responde por este mismo chat. No prometas tiempos." };
    }

    case "cancel_order": {
      const orders = await ctx.orders.recentByPhone(ctx.session.phone);
      const target = input.order ? orders[Number(input.order) - 1] : orders[orders.length - 1];
      if (!target) return { result: "No encontré ese pedido. Usa get_order_status para ver los pedidos del cliente." };
      const cancelled = await ctx.orders.cancel(target.id, "cliente");
      if (!cancelled) {
        return { result: `Ese pedido no se puede cancelar desde aquí (${statusText(target)}). Usa escalate_to_staff para que el equipo decida.` };
      }
      await alertStaff(ctx, `El cliente canceló el pedido #${cancelled.number} (${cop(cancelled.totalCop)}) antes de prepararse`);
      return { result: `Pedido de ${cop(cancelled.totalCop)} cancelado. Confírmaselo al cliente.` };
    }

    case "note_cash_bill": {
      const bill = Number(input.billCop);
      if (!Number.isFinite(bill) || bill < 2000 || bill > 500000) return { result: "Valor de billete no válido: pregunta con qué billete paga." };
      const note = `Paga con ${cop(bill)}`;
      if (draft.items.length > 0) {
        // Still being built: it travels in the address, as the courier and the cashier read it.
        draft.deliveryAddress = `${(draft.deliveryAddress ?? "").replace(/\.?\s*Paga con \$[\d.]+/i, "").trim()}${draft.deliveryAddress ? ". " : ""}${note}`.trim();
        ctx.store.save(ctx.session);
        return { result: `Anotado: ${note}. El domiciliario lleva la devuelta. Sigue con lo que falte del pedido; no avises al equipo.` };
      }
      const open = (await ctx.orders.recentByPhone(ctx.session.phone)).filter((o) => ["awaiting_payment", "pending_review", "approved", "ready", "on_the_way"].includes(o.status));
      const order = open.find((o) => o.paymentMethod === "cash") ?? open[0];
      if (!order) return { result: "El cliente no tiene un pedido abierto ni uno en curso. Si quiere pedir, toma el pedido y vuelve a usar esta herramienta." };
      const updated = await ctx.orders.noteCashBill(order, bill);
      // The courier may already have the order: tell them directly. Best effort (WhatsApp's 24h window).
      if (["approved", "ready", "on_the_way"].includes(order.status)) {
        for (const courier of effectiveCouriers(ctx.courierChatId)) {
          await ctx.whatsapp
            .sendText(courier, `💵 Pedido #${updated.number} (${updated.customerName}): el cliente paga con ${cop(bill)}. Lleva la devuelta.`)
            .catch((err) => console.error("Could not tell the courier about the change:", (err as Error).message));
        }
      }
      return { result: `Anotado en el pedido: ${note}. Dile al cliente que el domiciliario lleva la devuelta de ${cop(bill)}. No avises al equipo.` };
    }

    case "pay_cash_instead": {
      const unpaid = (await ctx.orders.recentByPhone(ctx.session.phone)).filter((o) => o.status === "awaiting_payment");
      const target = unpaid.find((o) => o.id === ctx.session.lastOrderId) ?? unpaid[unpaid.length - 1];
      const switched = target ? await ctx.orders.switchToCash(target.id) : null;
      if (!switched) return { result: "No hay un pedido por transferencia sin pagar. Si ya envió el comprobante o el pedido está en preparación, usa escalate_to_staff." };
      return {
        result: `Listo: el pedido de ${cop(switched.totalCop)} ahora se paga en EFECTIVO ${isPickup(switched) ? "al recoger" : "contra entrega"} y quedó en revisión del local. Díselo al cliente; ya no necesita el QR.`,
        confirmedOrderId: switched.id,
      };
    }

    case "reuse_last_delivery": {
      const prev = draft.previous;
      if (!prev?.zone || !prev.deliveryAddress) return { result: "No hay datos de un pedido anterior. Pide ubicación (request_location) o usa set_pickup." };
      if (!isPickup(prev) && !isDeliveryEnabled()) return { result: "Hoy no hay servicio a domicilio. Ofrece recoger en el local (set_pickup)." };
      Object.assign(draft, prev);
      ctx.store.save(ctx.session);
      return {
        result: isPickup(draft)
          ? `Datos del pedido anterior aplicados: ${draft.customerName}, recoge en el local.`
          : `Datos del pedido anterior aplicados: ${draft.customerName}, ${draft.deliveryAddress}, domicilio ${cop(draft.deliveryFeeCop)}.`,
      };
    }

    case "set_delivery_zone": {
      if (!isDeliveryEnabled()) return { result: "Hoy no hay servicio a domicilio. Ofrece recoger en el local (set_pickup)." };
      const zone = findZone(String(input.zone));
      if (!zone) {
        return { result: `"${input.zone}" no es un sector con precio fijo. Pide la ubicación (request_location) para calcular el domicilio por distancia.` };
      }
      if (zone.off) {
        return { result: `Hoy no hay domicilio a ${zone.name} (en este momento no estamos llegando hasta allá; no des otro motivo). Díselo al cliente y ofrécele recoger en el local (set_pickup).` };
      }
      const { name, feeCop: fee } = zone;
      if (isPickup(draft)) draft.deliveryAddress = undefined;
      draft.zone = fixedZoneLabel(name);
      draft.deliveryFeeCop = fee;
      ctx.store.save(ctx.session);
      return {
        result: `Domicilio a ${name}: ${cop(fee)} (precio fijo del sector).${draft.customerName && draft.deliveryAddress ? "" : " Falta nombre y dirección con referencias."}`,
      };
    }

    case "set_pickup": {
      draft.zone = PICKUP_ZONE;
      draft.deliveryAddress = PICKUP_ADDRESS;
      draft.deliveryFeeCop = 0;
      draft.deliveryLat = undefined;
      draft.deliveryLng = undefined;
      ctx.store.save(ctx.session);
      return {
        result: draft.customerName
          ? "Anotado: el cliente recoge en el local, sin costo de domicilio."
          : "Anotado: el cliente recoge en el local, sin costo de domicilio. Falta el nombre.",
      };
    }

    case "summarize_order": {
      if (draft.items.length === 0) return { result: "El pedido está vacío." };
      // An order of theirs that has not left yet: this one rides with it, so the summary already shows no second fee.
      const joins = draft.zone ? await ctx.orders.joinable(ctx.session.phone, draft) : null;
      if (joins && !isPickup(draft)) draft.deliveryFeeCop = 0;
      const subtotal = calcSubtotalCop(draft.items);
      const total = calcTotalCop(subtotal, draft.deliveryFeeCop);
      const lines = draft.items.map((i) => `- ${itemLabel(i)} — ${cop(i.unitPriceCop)} c/u [productId: ${i.productId}]`);
      return {
        result: [
          "Resumen del pedido:",
          ...lines,
          `Subtotal: ${cop(subtotal)}`,
          ...(isPickup(draft) ? [] : [`Domicilio: ${cop(draft.deliveryFeeCop)}${joins ? " (va con su pedido anterior, que aún no ha salido: no se cobra otro domicilio; díselo)" : ""}`]),
          `Total: ${cop(total)}`,
          draft.customerName ? `Cliente: ${draft.customerName}` : "Falta nombre",
          isPickup(draft) ? "Entrega: Recoge en el local" : draft.deliveryAddress ? `Dirección: ${draft.deliveryAddress}` : "Falta dirección",
        ].join("\n"),
      };
    }

    case "confirm_order": {
      const missing: string[] = [];
      if (draft.items.length === 0) missing.push("productos");
      if (!draft.customerName) missing.push("nombre");
      if (!draft.deliveryAddress) missing.push("dirección");
      if (!draft.zone) missing.push("ubicación con cobertura (request_location) o recoger en el local (set_pickup)");
      if (draft.items.some((i) => i.productId.startsWith("alitas_") && !i.notes)) {
        missing.push("salsa de las alitas y salsa de las papas (pregúntalas y guárdalas con set_item_notes)");
      }
      if (missing.length) return { result: `Falta información: ${missing.join(", ")}.` };

      const method = input.paymentMethod as PaymentMethod;
      const pickup = isPickup(draft);
      // More food for an order that has not left yet: same trip, so the customer pays only what was added.
      const first = await ctx.orders.joinable(ctx.session.phone, draft);
      if (first && !pickup) draft.deliveryFeeCop = 0;
      const addition = first
        ? ` Es una ADICIÓN a su pedido anterior${first.kitchenTurn ? ` (turno ${first.kitchenTurn})` : ""}, que todavía no ha salido: ${pickup ? "se entrega junto con ese" : "va en el mismo domicilio y NO se cobra domicilio otra vez"}. Díselo así al cliente: solo paga lo que agregó.`
        : "";
      let order = await ctx.orders.confirm(ctx.session.phone, draft, method, first?.number);
      // Someone has to hold the first order so both leave together: the shop asked for an alert (29 Dec 2026).
      if (first) {
        await alertStaff(
          ctx,
          `ADICIÓN al pedido #${first.number}${first.kitchenTurn ? ` (turno ${first.kitchenTurn})` : ""} de ${first.customerName}: ${order.items.map(itemLabel).join(", ")}. Miren si alcanzan a incluirla antes de que salga; no se cobró otro domicilio.`,
        );
      }
      const proof = method === "transfer" ? draft.pendingProof : undefined;
      if (proof) order = await ctx.orders.attachProof(order.id, proof.path, proof.check);
      // Keep name and delivery data so the customer's next order can reuse them.
      const { items: _items, previous: _previous, lastCartId: _lastCartId, pendingProof: _pendingProof, ...customerData } = draft;
      ctx.session.draft = { ...emptyDraft(), previous: customerData };
      ctx.store.save(ctx.session);
      const total = cop(order.totalCop);
      if (proof) {
        return {
          result: `Pedido creado por ${total}${pickup ? " (el cliente recoge en el local)" : ""}.${addition} El comprobante que el cliente envió antes YA quedó adjunto y el pago está en revisión del local. NO envíes el QR; dile que el local revisa el pago y le confirma.`,
          confirmedOrderId: order.id,
        };
      }
      if (method === "transfer") {
        return {
          result: `Pedido creado por ${total}${pickup ? " (el cliente recoge en el local)" : ""}.${addition} Pago por transferencia: envía el QR (send_qr).`,
          confirmedOrderId: order.id,
        };
      }
      return {
        result: pickup
          ? `Pedido creado por ${total}.${addition} El cliente recoge en el local y paga en efectivo al recoger. Queda pendiente de confirmación del local; dile que le avisan cuando esté listo.`
          : `Pedido creado por ${total}.${addition} Pago en efectivo contra entrega. Queda pendiente de confirmación del local.`,
        confirmedOrderId: order.id,
      };
    }

    case "send_catalog": {
      try {
        await ctx.whatsapp.sendCatalog(ctx.session.phone, "Mira nuestro menú y arma tu pedido desde el catálogo 🍔🍗");
        return { result: "Catálogo enviado. No repitas el menú en texto." };
      } catch (err) {
        console.error("send_catalog failed:", (err as Error).message);
        return { result: "No se pudo enviar el catálogo. Muestra el menú en texto con get_menu.", silent: true };
      }
    }

    case "get_best_sellers": {
      const top = await ctx.orders.bestSellers();
      if (top.length === 0) {
        return { result: "Aún no hay datos suficientes. NO digas que algún producto es el más pedido o el favorito." };
      }
      return { result: `Más pedidos (últimos 30 días):\n${top.map((t) => `- ${t.name}`).join("\n")}` };
    }

    case "send_qr": {
      // The turn ends after this tool, so the caption carries the order number and amount.
      const order = ctx.session.lastOrderId ? await ctx.orders.getById(ctx.session.lastOrderId) : null;
      const head = order ? `Total a pagar: ${cop(order.totalCop)}. ` : "";
      await ctx.whatsapp.sendImage(
        ctx.session.phone,
        ctx.qrImagePath,
        `${head}Escanea este QR para pagar por transferencia y envíanos la foto del comprobante.${ctx.paymentKey ? `\nSi el QR no te abre, paga con la llave *${ctx.paymentKey}*.` : ""}\n\n⚠️ Recuerda: solo empezamos a preparar tu pedido cuando confirmemos la transferencia.`,
      );
      return { result: "QR de pago enviado al cliente." };
    }

    default:
      return { result: `Herramienta desconocida: ${name}.` };
  }
}
