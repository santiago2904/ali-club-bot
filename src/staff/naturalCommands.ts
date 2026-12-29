import type { LlmClient } from "../agent/llmClient";
import { statusText, type Order } from "../domain/order";
import { parseStaffCommand } from "./control";

/** What an admin meant when they wrote in their own words instead of an exact command. */
export type StaffIntent =
  | { kind: "commands"; commands: string[] }
  /** The admin is not giving an order to the bot: they are trying it as a customer. */
  | { kind: "customer" }
  /** An admin request no command covers, or one missing a detail; `reply` says what. */
  | { kind: "unknown"; reply: string };

export const COMMAND_HELP = [
  "🧾 *Pedidos*",
  "pedidos — ver los que están abiertos",
  "aprobar 12 · aprobar 12 45 (con turno de cocina 45)",
  "rechazar 12 motivo · turno 12 45",
  "listo 12 · salio 12 · entregado 12",
  "🛵 *Domicilios*",
  "domicilio off · domicilio off hasta 10pm · domicilio on",
  "domiciliario 3001234567 · domiciliario ninguno",
  "sector pandora 6000 · sector pandora off / on · sectores",
  "sector pandora cierra 9pm (todas las noches) · sector pandora cierra nunca",
  "noche (lugares sin domicilio de noche) · noche agregar pandora · noche quitar nariño · noche semana 7:30pm · noche finde 7pm",
  "🍗 *Cocina*",
  "agotado alitas · disponible alitas · agotados",
  "demorado alitas 40 · a tiempo alitas · demorados",
  "tiempo 30 (cuánto se demoran los pedidos hoy) · tiempo off",
  "🤖 *Bot y equipo*",
  "estado · bot off / on · bot off 3001234567",
  "sistema on / off (enviar los pedidos a la caja)",
  "admin 3001234567 · admin quitar 3001234567 · admin",
  "",
  "También me puedes escribir o mandar un audio normal, por ejemplo: «se acabaron las alitas», «aprueba el de Camila, turno 45» o «hoy no subimos a Belencito».",
].join("\n");

const SYSTEM = [
  "Traduces lo que escribe un administrador de un negocio de comidas (Ali~club, Medellín) a los comandos exactos de su bot de WhatsApp.",
  "El administrador escribe en español coloquial, a veces por nota de voz transcrita (puede traer errores).",
  "",
  "COMANDOS (escríbelos EXACTAMENTE con esta forma, en minúscula, sin texto extra):",
  "- aprobar <pedido>            aprueba/confirma/monta el pedido. Con turno de cocina: aprobar <pedido> <turno>",
  "- rechazar <pedido> <motivo>  rechaza el pedido; el motivo se le dice al cliente",
  "- turno <pedido> <turno>      le pone el turno de cocina a un pedido ya aprobado",
  "- listo <pedido>              ya está preparado (todavía no ha salido)",
  "- salio <pedido>              ya salió con el domiciliario, va en camino",
  "- entregado <pedido>          ya se entregó o el cliente lo recogió",
  "- pedidos                     ver los pedidos abiertos",
  "- domicilio off | domicilio off hasta <hora, p. ej. 10pm o 9:30pm> | domicilio on",
  "- domiciliario <celular de 10 dígitos>[, <otro>] | domiciliario ninguno",
  "- sector <nombre> <precio en pesos, p. ej. 6000>   cambia o crea el precio del domicilio a un sector",
  "- sector <nombre> off | sector <nombre> on         cierra o abre el domicilio a un sector por hoy (lluvia, no suben motos)",
  "- sector <nombre> cierra <hora, p. ej. 9pm o 9:30pm> | sector <nombre> cierra nunca   todas las noches desde esa hora no hay domicilio a ese sector",
  "- noche | noche agregar <lugar> | noche quitar <lugar> | noche semana <hora> | noche finde <hora>   lista de lugares a los que NO se va de noche y desde qué hora: 'semana' = lunes a jueves, 'finde' = viernes, sábado y domingo. Úsalo cuando hablen de no ir a un lugar 'de noche' o 'después de tal hora' como regla general; 'sector <nombre> cierra <hora>' es solo para darle a UN sector una hora distinta.",
  "- sectores",
  "- agotado <producto> | disponible <producto> | disponible todo | agotados",
  "- demorado <producto> [minutos] | a tiempo <producto> | a tiempo todo | demorados",
  "- admin <celular> | admin quitar <celular> | admin",
  "- bot off | bot on | bot off <celular del cliente> | bot on <celular del cliente>",
  "- sistema off | sistema on      desconecta o conecta el envío de pedidos al sistema del local (la caja, el punto de venta, «Por enlace»). NO es lo mismo que apagar el bot",
  "- tiempo <minutos> | tiempo off   cuánto se están demorando los pedidos hoy, en MINUTOS (el bot se lo dice a los clientes como 'aproximadamente').",
  "                                 Convierte lo que diga: 'una hora' = 60, 'hora y media' = 90, 'entre 40 y 50' = 50 (usa el mayor), 'tres cuartos de hora' = 45.",
  "                                 'tiempo off' cuando diga que ya está normal o que el bot use el tiempo de la cocina/del sistema.",
  "- estado                      cómo está todo",
  "- ayuda                       lista de comandos",
  "",
  "REGLAS:",
  "- <producto> es una o dos palabras del menú en singular o plural (alitas, taco mixto, hamburguesa, papas club, picada).",
  "  Si nombra varios productos o sectores, devuelve un comando por cada uno.",
  "- <pedido> es el número del pedido del bot. Si el administrador no da el número pero sí un nombre de cliente o un",
  "  turno, búscalo en PEDIDOS ABIERTOS; úsalo SOLO si coincide con un único pedido. Nunca adivines un número.",
  "  Si dice 'el último' o 'todos', resuélvelo con esa lista (un comando por pedido).",
  "- Si falta un dato necesario (qué pedido, qué producto, qué número) o hay duda entre dos pedidos, usa kind=unknown y",
  "  en reply di en una frase corta qué falta. No ejecutes nada a medias.",
  "- Si el mensaje es alguien pidiendo comida, saludando o preguntando como lo haría un CLIENTE (está probando el bot),",
  "  usa kind=customer.",
  "- El administrador también puede estar pidiendo comida como cliente. Si hay CONVERSACIÓN COMO CLIENTE y el mensaje",
  "  responde a lo último que el bot le preguntó ahí (cuál producto, tamaño, precio, salsa, dirección, forma de pago, sí/no),",
  "  es kind=customer aunque traiga un número: «la de 15» después de «¿Sencilla ($15.000) o doble ($21.000)?» es la de",
  "  $15.000, NO el pedido 15.",
  "- Si es una petición de administrador que ningún comando cubre, usa kind=unknown y dilo en reply.",
  "- Responde SIEMPRE llamando la herramienta staff_intent, una sola vez.",
].join("\n");

const TOOL = {
  name: "staff_intent",
  description: "Devuelve lo que el administrador quiso decir.",
  input_schema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["commands", "customer", "unknown"] },
      commands: { type: "array", items: { type: "string" }, description: "Comandos exactos, en el orden en que deben correr." },
      reply: { type: "string", description: "Solo con kind=unknown: qué falta o qué no se puede hacer, en una frase." },
    },
    required: ["kind"],
  },
};

const openOrdersText = (orders: Order[]): string =>
  orders.length
    ? orders
        .map((o) => `#${o.number}${o.kitchenTurn ? ` (turno ${o.kitchenTurn})` : ""}: ${o.customerName}, $${o.totalCop.toLocaleString("es-CO")}, ${statusText(o)}`)
        .join("\n")
    : "(ninguno)";

/** Turns free text into commands the exact parser accepts. Anything it cannot validate is dropped. */
export async function interpretStaffMessage(llm: LlmClient, text: string, openOrders: Order[], lastBotMessage?: string): Promise<StaffIntent> {
  const res = await llm.complete(
    `${SYSTEM}\n\nPEDIDOS ABIERTOS:\n${openOrdersText(openOrders)}${
      lastBotMessage ? `\n\nCONVERSACIÓN COMO CLIENTE (lo último que el bot le dijo a este administrador): «${lastBotMessage.slice(0, 400)}»` : ""
    }`,
    [{ role: "user", content: [{ type: "text", text }] }],
    [TOOL],
  );
  const input = res.toolUses.find((t) => t.name === "staff_intent")?.input ?? {};
  if (input.kind === "customer") return { kind: "customer" };
  const commands = (Array.isArray(input.commands) ? input.commands : [])
    .map((c: unknown) => String(c).trim())
    .filter((c: string) => parseStaffCommand(c));
  if (input.kind === "commands" && commands.length) return { kind: "commands", commands: commands.slice(0, 8) };
  return { kind: "unknown", reply: typeof input.reply === "string" && input.reply.trim() ? input.reply.trim() : "No entendí qué quieres que haga." };
}
