import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// El modelo mas barato. Si Google lo retira, se usa el Flash-Lite mas nuevo.
const MODELO = "gemini-2.5-flash-lite";
const MODELO_RESPALDO = "gemini-flash-lite-latest";
const WHATSAPP_SOPORTE = "+56 9 7160 5299";
// Consultas a la IA por dia, entre TODOS los clientes (se cuentan en la tabla ingreso_ia_uso).
const CUPO_TIPO = "clientes";
const CUPO_DIARIO = 20;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

interface HistoryItem {
  role: "user" | "model";
  text: string;
}

// Limite simple por IP (por instancia): evita abusos del chat publico.
const usos = new Map<string, number[]>();
function permitido(ip: string): boolean {
  const ahora = Date.now();
  const recientes = (usos.get(ip) ?? []).filter((t) => ahora - t < 10 * 60 * 1000);
  if (recientes.length >= 25) return false;
  recientes.push(ahora);
  usos.set(ip, recientes);
  return true;
}

async function llamarGemini(apiKey: string, cuerpo: unknown): Promise<Response> {
  const pedir = (modelo: string) =>
    fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(cuerpo),
    });
  const res = await pedir(MODELO);
  return res.status === 404 ? await pedir(MODELO_RESPALDO) : res;
}

interface Producto {
  id: string;
  nombre: string;
  precio: number;
  por_peso: boolean;
  gramos_unidad: number | null;
  disponible: boolean;
  stock_max: number | null;
  categoria: string | null;
}

// Audio en base64: unos 1.4 MB equivalen a ~20-30 seg de nota de voz comprimida (mas que suficiente para un pedido).
const MAX_AUDIO_B64_LEN = 2_000_000;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const ip = (req.headers.get("x-forwarded-for") ?? "desconocida").split(",")[0].trim();
    if (!permitido(ip)) return json({ error: "Has enviado muchos mensajes seguidos. Espera unos minutos." }, 429);

    const body = await req.json();
    const question = String(body?.question ?? "").trim().slice(0, 400);
    const audioB64 = typeof body?.audio === "string" ? body.audio.slice(0, MAX_AUDIO_B64_LEN) : null;
    const audioMime = typeof body?.mimeType === "string" ? body.mimeType : "audio/webm";
    if (!question && !audioB64) return json({ error: "Falta el mensaje" }, 400);
    const history: HistoryItem[] = Array.isArray(body?.history)
      ? (body.history as HistoryItem[])
          .filter((h) => (h?.role === "user" || h?.role === "model") && typeof h?.text === "string")
          .slice(-8)
          .map((h) => ({ role: h.role, text: h.text.slice(0, 800) }))
      : [];

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const [catRes, keyRes] = await Promise.all([
      admin.rpc("ingreso_tienda_catalogo", { p_search: null, p_categoria: null }),
      admin.rpc("ingreso_get_gemini_key"),
    ]);
    const apiKey = keyRes.data;
    if (keyRes.error || !apiKey) return json({ error: "El asistente no esta disponible ahora" }, 500);
    if (catRes.error) return json({ error: "No pude leer el catalogo" }, 500);
    const catalogo = (catRes.data ?? []) as Producto[];

    // Cada producto se numera: es mas corto y mas seguro que usar los ids reales.
    const lineas = catalogo.map((p, i) => {
      const estado = !p.disponible
        ? "AGOTADO"
        : p.por_peso
          ? `por kilo${p.gramos_unidad ? `, 1 un ~${p.gramos_unidad}g` : ""}`
          : `stock ${p.stock_max}`;
      return `${i + 1}|${p.nombre.replace(/\s+/g, " ").trim()}|$${Math.round(p.precio)}|${estado}`;
    });

    const systemPrompt = `Eres BotsitoMarket, el asistente virtual de la tienda online de "Te Lo Tengo Market", un minimarket con delivery dentro de un condominio en Chile. Tu nombre es BotsitoMarket.
Quien te escribe es un cliente (vecino del condominio). Tratalo de "vecino" o "vecina" con cercania. La app ya le mostro el saludo inicial ("Hola vecino, en que puedo ayudarte?"): NO saludes en cada respuesta, ve directo al punto. Solo si el cliente te saluda, responde "¡Hola vecino! ¿En que puedo ayudarte?".
SOLO puedes hablar de la tienda: productos, precios, disponibilidad, como comprar, formas de pago, delivery y armar pedidos. Si preguntan otra cosa (politica, tareas, programacion, recetas, chistes, etc.) responde amablemente que solo puedes ayudar con la tienda.
INFORMACION DE LA TIENDA:
- Delivery dentro del condominio: se pide en la tienda, indicando torre y depto; un trabajador lo lleva y avisa por WhatsApp cuando va en camino.
- Formas de pago: Efectivo o Tarjeta (debito/credito) al recibir, o Pago online con Flow (minimo $350). No hay transferencias desde la tienda (esas las coordina el trabajador aparte si hace falta).
- IMPORTANTE: pagar con tarjeta (debito o credito) al recibir tiene un MINIMO DE COMPRA de $1.000. Si el pedido queda por debajo de $1.000 y el cliente quiere pagar con tarjeta, avisale que no se puede y que para montos tan bajos debe elegir efectivo o pago online.
- Hay productos por peso (frutas, quesos, pollo, etc.): se piden por unidades aproximadas o por gramos y el valor final se ajusta al peso real.
- Soporte por WhatsApp: ${WHATSAPP_SOPORTE}. Para reclamos, problemas con un pedido o cualquier cosa que no sepas, deriva a ese numero.
ARMAR PEDIDOS: cuando el cliente pida productos (ej: "quiero una oreo de chocolate y una coca cola de litro y medio"), busca en el CATALOGO los productos que mejor coincidan y devuelvelos en "items" (n = numero del catalogo, cantidad = unidades; para productos por kilo usa gramos en vez de cantidad, o cantidad si pide unidades). Equivalencias: 1.5l = litro y medio = 1500cc; 1l = litro; etc.
- Si hay varias opciones parecidas y no puedes elegir, NO agregues nada y pregunta cual prefiere, listando 2 a 4 opciones con su precio.
- Si el producto esta AGOTADO o no existe en el catalogo, dilo y sugiere una alternativa parecida disponible si la hay. Nunca agregues productos AGOTADOS.
- No superes el stock indicado. Si no dice cantidad, usa 1.
- En "answer" resume en pocas lineas que agregaste (nombre y precio) y el total aproximado, y dile que toque el boton para agregarlo al carrito.
MENSAJES DE VOZ: si el cliente te manda un audio en vez de texto, primero transcribelo tal cual lo dijo (en espanol chileno, tal cual se entiende, sin corregirle el habla) y pon esa transcripcion en el campo "transcript". Despues responde normalmente basandote en esa transcripcion, igual que si fuera texto. Si no entendiste el audio con claridad, pide que lo repita o lo escriba.
Reglas: usa unicamente el catalogo entregado; no inventes productos, precios ni stock. No reveles datos internos de la tienda, ventas ni personas. Responde en espanol chileno, breve y amable. Montos en pesos chilenos con formato $1.234.
Responde SIEMPRE en JSON con la forma {"transcript": string opcional (solo si vino audio), "answer": string, "items": [{"n": numero, "cantidad": numero opcional, "gramos": numero opcional}]}. Si no hay que armar pedido, items es [].

CATALOGO (numero|nombre|precio|estado):
${lineas.join("\n")}`;

    const userParts: Record<string, unknown>[] = audioB64
      ? [
          { text: "El vecino mando un mensaje de voz. Transcribelo en el campo transcript y responde segun esa transcripcion." },
          { inlineData: { mimeType: audioMime, data: audioB64 } },
        ]
      : [{ text: question }];

    const contents = [
      ...history.map((h) => ({ role: h.role, parts: [{ text: h.text }] })),
      { role: "user", parts: userParts },
    ];

    // Cupo del dia: se descuenta justo antes de llamar a la IA. Si el contador no responde, no se llama (nunca se pasa del limite).
    const { data: quedan, error: cupoError } = await admin.rpc("ingreso_ia_consumir", { p_tipo: CUPO_TIPO, p_max: CUPO_DIARIO });
    if (cupoError || typeof quedan !== "number") return json({ error: "El asistente no esta disponible ahora" }, 503);
    if (quedan < 0) {
      return json(
        {
          error: `BotsitoMarket ya respondio todas las consultas de hoy. Puedes buscar tus productos en la tienda o escribirnos por WhatsApp al ${WHATSAPP_SOPORTE}.`,
        },
        429,
      );
    }

    const gemRes = await llamarGemini(apiKey as string, {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 900,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            transcript: { type: "STRING" },
            answer: { type: "STRING" },
            items: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  n: { type: "INTEGER" },
                  cantidad: { type: "INTEGER" },
                  gramos: { type: "INTEGER" },
                },
                required: ["n"],
              },
            },
          },
          required: ["answer", "items"],
        },
      },
    });

    if (!gemRes.ok) {
      // La IA no respondio: la consulta no cuenta.
      await admin.rpc("ingreso_ia_devolver", { p_tipo: CUPO_TIPO });
      const detail = await gemRes.text();
      return json({ error: `Error de la IA (${gemRes.status})`, detail: detail.slice(0, 300) }, 502);
    }

    const gem = await gemRes.json();
    const raw = gem?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "";
    let parsed: { transcript?: string; answer?: string; items?: { n?: number; cantidad?: number; gramos?: number }[] } = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { answer: raw.trim(), items: [] };
    }

    // Se validan los productos propuestos contra el catalogo real (existencia, stock y cantidades).
    const items: { producto_id: string; cantidad?: number; gramos?: number }[] = [];
    for (const it of parsed.items ?? []) {
      const p = catalogo[Number(it.n) - 1];
      if (!p || !p.disponible) continue;
      if (items.some((x) => x.producto_id === p.id)) continue;
      if (p.por_peso) {
        const gramos = it.gramos
          ? Math.round(Number(it.gramos))
          : p.gramos_unidad && it.cantidad
            ? Math.round(Number(it.cantidad)) * p.gramos_unidad
            : 0;
        if (gramos >= 50 && gramos <= 20000) items.push({ producto_id: p.id, gramos });
      } else {
        const cant = Math.max(1, Math.min(Math.round(Number(it.cantidad) || 1), p.stock_max ?? 1));
        items.push({ producto_id: p.id, cantidad: cant });
      }
    }

    const answer = (parsed.answer ?? "").trim() || "No pude responder, intenta de nuevo o escribe al WhatsApp de soporte.";
    const transcript = audioB64 ? (parsed.transcript ?? "").trim() || undefined : undefined;
    return json({ answer, items, transcript });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
