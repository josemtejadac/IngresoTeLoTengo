import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// El modelo mas barato. Si Google lo retira, se usa el Flash-Lite mas nuevo.
const MODELO = "gemini-2.5-flash-lite";
const MODELO_RESPALDO = "gemini-flash-lite-latest";
// Consultas a la IA por dia del administrador, sumando BotsitoMarket y el analisis de Estadisticas.
const CUPO_TIPO = "admin";
const CUPO_DIARIO = 5;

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

interface HistoryItem {
  role: "user" | "model";
  text: string;
}

// Limite simple por usuario (por instancia): evita abusos.
const usos = new Map<string, number[]>();
function permitido(uid: string): boolean {
  const ahora = Date.now();
  const recientes = (usos.get(uid) ?? []).filter((t) => ahora - t < 10 * 60 * 1000);
  if (recientes.length >= 30) return false;
  recientes.push(ahora);
  usos.set(uid, recientes);
  return true;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const token = authHeader.replace(/^Bearer\s+/i, "");
    if (!token) return json({ error: "No autorizado" }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const { data: userData, error: userError } = await admin.auth.getUser(token);
    if (userError || !userData?.user) return json({ error: "No autorizado" }, 401);
    const uid = userData.user.id;

    const { data: perfil } = await admin.from("ingreso_profiles").select("role, full_name").eq("id", uid).single();
    if (!perfil || perfil.role !== "admin") return json({ error: "Solo el administrador puede usar esto" }, 403);

    if (!permitido(uid)) return json({ error: "Has enviado muchas preguntas seguidas. Espera unos minutos." }, 429);

    const body = await req.json();
    const question = String(body?.question ?? "").trim().slice(0, 500);
    const history: HistoryItem[] = Array.isArray(body?.history)
      ? (body.history as HistoryItem[])
          .filter((h) => (h?.role === "user" || h?.role === "model") && typeof h?.text === "string")
          .slice(-10)
          .map((h) => ({ role: h.role, text: h.text.slice(0, 1500) }))
      : [];
    const estadisticas = body?.estadisticas ?? null;
    if (!estadisticas) return json({ error: "Faltan los datos de estadisticas" }, 400);

    const { data: apiKey, error: keyError } = await admin.rpc("ingreso_get_gemini_key");
    if (keyError || !apiKey) return json({ error: "El asistente no esta disponible ahora" }, 500);

    const topProductos = (estadisticas.top_productos ?? [])
      .map((p: { nombre: string; unidades: number; gramos: number; ingresos: number }) =>
        `${p.nombre} | vendidas: ${p.unidades > 0 ? p.unidades + " un" : ""}${p.gramos > 0 ? p.gramos + " g" : ""} | ingresos: $${Math.round(p.ingresos)}`,
      )
      .join("\n");
    const sinVenta = (estadisticas.sin_venta ?? [])
      .map((p: { nombre: string; stock: number; precio: number }) => `${p.nombre} | stock: ${p.stock} | precio: $${Math.round(p.precio)}`)
      .join("\n");

    const datosResumen = `Periodo analizado: ultimos ${estadisticas.periodo_dias} dias.
Ventas totales acumuladas historicas: ${estadisticas.total_ventas}.
Ingresos del periodo: $${Math.round(estadisticas.ingresos_periodo)}.

PRODUCTOS MAS VENDIDOS DEL PERIODO (nombre | cantidad vendida | ingresos que genero):
${topProductos || "(sin datos)"}

PRODUCTOS ACTIVOS SIN NINGUNA VENTA EN EL PERIODO (nombre | stock actual | precio):
${sinVenta || "(ninguno, todo se ha vendido)"}`;

    const esInicial = !question;
    const systemPrompt = `Eres un analista de datos que ayuda al dueño ("${perfil.full_name ?? "el administrador"}") de un minimarket con delivery a entender las ventas de su negocio.
Solo tienes la informacion de ventas entregada abajo: nunca inventes numeros, productos ni datos que no esten ahi. Si no tienes informacion suficiente para responder algo, dilo con honestidad y sugiere que registre mas ventas o revise otra seccion de la app.
Tu tono es cercano, directo y practico (espanol chileno), como un socio que quiere ayudar a vender mas y perder menos plata. Evita tecnicismos de marketing o estadistica; habla en plata y productos concretos.
Montos siempre en pesos chilenos con formato $1.234.
${esInicial
  ? "El administrador pidio un analisis general: dale un analisis breve (4 a 6 lineas o una lista corta) con lo mas importante que deberia saber ahora mismo de estos datos: que le esta funcionando bien, que deberia revisar, y una sugerencia concreta de accion."
  : "El administrador te esta preguntando algo especifico. Respondele directo a su pregunta usando SOLO los datos entregados."}

DATOS DE VENTAS:
${datosResumen}`;

    const contents = [
      ...history.map((h) => ({ role: h.role, parts: [{ text: h.text }] })),
      { role: "user", parts: [{ text: esInicial ? "Dame el analisis general." : question }] },
    ];

    // Cupo del dia: se descuenta justo antes de llamar a la IA. Si el contador no responde, no se llama (nunca se pasa del limite).
    const { data: quedan, error: cupoError } = await admin.rpc("ingreso_ia_consumir", { p_tipo: CUPO_TIPO, p_max: CUPO_DIARIO });
    if (cupoError || typeof quedan !== "number") return json({ error: "El asistente no esta disponible ahora" }, 503);
    if (quedan < 0) {
      return json({ error: `Ya usaste las ${CUPO_DIARIO} consultas de IA de hoy (BotsitoMarket y Estadisticas). Mañana se renuevan.` }, 429);
    }

    const gemRes = await llamarGemini(apiKey as string, {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: { temperature: 0.3, maxOutputTokens: 700 },
    });

    if (!gemRes.ok) {
      // La IA no respondio: la consulta no cuenta.
      await admin.rpc("ingreso_ia_devolver", { p_tipo: CUPO_TIPO });
      const detail = await gemRes.text();
      return json({ error: `Error de la IA (${gemRes.status})`, detail: detail.slice(0, 300) }, 502);
    }

    const gem = await gemRes.json();
    const texto = (gem?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "").trim();
    const aviso = `(Te ${quedan === 1 ? "queda 1 consulta" : `quedan ${quedan} consultas`} de IA hoy.)`;
    return json({ answer: texto ? `${texto}\n\n${aviso}` : "No pude responder, intenta de nuevo." });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
