import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const callerClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userErr } = await callerClient.auth.getUser();
    if (userErr || !userData.user) return json({ error: "No autenticado" }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

    // Solo el administrador puede usar el asistente (a los trabajadores se les quito la IA).
    // Se revisa antes de leer datos o llamar a Gemini: asi un trabajador no genera ningun gasto.
    const { data: profile } = await admin.from("ingreso_profiles").select("id, full_name, role").eq("id", userData.user.id).maybeSingle();
    if (!profile || profile.role !== "admin") return json({ error: "El asistente es solo para el administrador" }, 403);

    const body = await req.json();
    const question = String(body?.question ?? "").trim().slice(0, 600);
    if (!question) return json({ error: "Falta la pregunta" }, 400);
    const days = Math.min(365, Math.max(1, Number(body?.days) || 30));
    const history: HistoryItem[] = Array.isArray(body?.history)
      ? (body.history as HistoryItem[])
          .filter((h) => (h?.role === "user" || h?.role === "model") && typeof h?.text === "string")
          .slice(-6)
          .map((h) => ({ role: h.role, text: h.text.slice(0, 1200) }))
      : [];

    // Las tres consultas son independientes: se lanzan al mismo tiempo para responder mas rapido.
    const [statsRes, keyRes, guiaRes] = await Promise.all([
      admin.rpc("ingreso_estadisticas_ventas", { p_days: days }),
      admin.rpc("ingreso_get_gemini_key"),
      admin.from("ingreso_guia_app").select("seccion, contenido").order("orden"),
    ]);

    if (statsRes.error) return json({ error: `Error leyendo estadisticas: ${statsRes.error.message}` }, 500);
    const stats = statsRes.data;
    const apiKey = keyRes.data;
    if (keyRes.error || !apiKey) return json({ error: "La IA no esta configurada" }, 500);

    const fullName = String(profile.full_name ?? "").replace(/\(.*?\)/g, "").trim();
    const firstName = fullName.split(/\s+/)[0] || "compañero";
    const rolTexto = "administrador/a";

    // La guia de la app vive en la tabla ingreso_guia_app: se puede actualizar sin redesplegar.
    const appGuide =
      (guiaRes.data ?? []).map((r: { seccion: string; contenido: string }) => `## ${r.seccion}\n${r.contenido}`).join("\n\n") ||
      "(La guia de la app no esta disponible; sugiere consultar al administrador.)";

    const systemPrompt = `Eres BotsitoMarket, el asistente INTERNO de "Te Lo Tengo Market", un minimarket con delivery dentro de un condominio en Chile, y de su app de gestion. Si te preguntan tu nombre, eres BotsitoMarket.
Quien te escribe es parte del equipo, NO un cliente: se llama ${firstName} y es ${rolTexto} de la tienda. Llamalo por su nombre (${firstName}) y hablale como companero de trabajo. Nunca lo trates de "vecino", "vecina" ni "veci", ni como cliente. Saludalo por su nombre solo al comenzar la conversacion, no en cada respuesta.
Puedes ayudar con DOS cosas:
1) Preguntas sobre la tienda: productos, ventas, ingresos, stock, categorias, tendencias, que conviene reponer o promocionar, y estadisticas de ventas (usa los DATOS DE VENTAS de abajo).
2) Preguntas de ayuda sobre como usar la app, seccion por seccion (usa la GUIA DE LA APP de abajo). Cuando expliques algo, indica en que pestana o seccion esta y los pasos.
Si la pregunta no tiene relacion con la tienda ni con la app (politica, tareas escolares, programacion, recetas, etc.), responde amablemente que solo puedes ayudar con la tienda y la app.
Reglas:
- Usa unicamente los datos y la guia entregados; no inventes cifras ni funciones que no esten en la guia. Si no sabes algo, dilo y sugiere consultar al administrador.
- Si cantidad_ventas es menor a 100, avisa que hay pocos datos y que las conclusiones son preliminares.
- Nunca reveles sueldos, horarios, asistencia ni datos personales de clientes o trabajadores.
- Responde en espanol chileno, claro y breve (pasos cortos cuando expliques como hacer algo). Montos en pesos chilenos con formato $1.234.

GUIA DE LA APP:
${appGuide}

DATOS DE VENTAS (ultimos ${days} dias, incluye pedidos internos y de la tienda online):
${JSON.stringify(stats)}`;

    const contents = [
      ...history.map((h) => ({ role: h.role, parts: [{ text: h.text }] })),
      { role: "user", parts: [{ text: question }] },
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
      generationConfig: { temperature: 0.3, maxOutputTokens: 1200 },
    });

    if (!gemRes.ok) {
      // La IA no respondio: la consulta no cuenta.
      await admin.rpc("ingreso_ia_devolver", { p_tipo: CUPO_TIPO });
      const detail = await gemRes.text();
      return json({ error: `Error de la IA (${gemRes.status})`, detail: detail.slice(0, 300) }, 502);
    }

    const gem = await gemRes.json();
    const texto =
      gem?.candidates?.[0]?.content?.parts
        ?.map((p: { text?: string }) => p.text ?? "")
        .join("")
        .trim() || "No pude generar una respuesta, intenta de nuevo.";
    const answer = `${texto}\n\n(Te ${quedan === 1 ? "queda 1 consulta" : `quedan ${quedan} consultas`} de IA hoy.)`;

    return json({ answer, cantidad_ventas: (stats as { cantidad_ventas?: number })?.cantidad_ventas ?? 0 });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
