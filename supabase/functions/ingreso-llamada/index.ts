import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";

// Llamada de voz con 3 agentes (Gemini Live). Esta funcion:
//  * entrega permisos temporales de un solo uso para abrir la conversacion de voz (la clave de Google nunca sale de aqui),
//  * y responde las consultas de datos de los agentes: SOLO LECTURA y SOLO tablas de Te Lo Tengo.
// Solo para administradores.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MODELO_LIVE = "gemini-4-live";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

// Tablas que pueden consultar los agentes. Quedan fuera las suscripciones de notificaciones (claves de dispositivos)
// y la configuracion interna. Nada de otros proyectos de la base.
const TABLAS = [
  "ingreso_abonos", "ingreso_arqueo", "ingreso_attendance", "ingreso_configuracion", "ingreso_cupones",
  "ingreso_cupones_enviados", "ingreso_cupones_usos", "ingreso_extension_horas", "ingreso_factura_alias",
  "ingreso_feriado_exclusion", "ingreso_feriados", "ingreso_guia_app", "ingreso_horario_excepciones",
  "ingreso_horario_tienda", "ingreso_mermas", "ingreso_pagos_sueldo", "ingreso_pedido_items", "ingreso_pedidos",
  "ingreso_pedidos_tienda", "ingreso_pedidos_tienda_items", "ingreso_pendientes", "ingreso_productos",
  "ingreso_profiles", "ingreso_promo_componentes", "ingreso_reportes_limpieza", "ingreso_tareas_limpieza",
  "ingreso_weekly_bonus",
];
const TABLAS_OK = new Set(TABLAS);

// Columnas que guardan a un trabajador: se agrega su nombre al lado para que el agente no tenga que buscarlo.
const COLS_PERSONA = new Set([
  "worker_id", "pagado_por", "entregado_por", "entrega_fisica_por", "creado_por", "enviado_por", "paid_by",
  "creada_por", "completada_por",
]);

const NOMBRE_OK = /^[a-z_][a-z0-9_]{0,62}$/;

// ---------------- fechas en hora de Chile ----------------
function offsetChileMin(d: Date): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Santiago", hour12: false, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(d).map((x) => [x.type, x.value]),
  );
  const comoUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((comoUtc - d.getTime()) / 60000);
}

/** Instante (UTC) en que empieza el dia AAAA-MM-DD en Chile. */
function inicioDiaChile(fecha: string): Date {
  const [y, m, d] = fecha.split("-").map(Number);
  const base = Date.UTC(y, m - 1, d);
  let t = base - offsetChileMin(new Date(base)) * 60000;
  t = base - offsetChileMin(new Date(t)) * 60000;
  return new Date(t);
}

function sumarDias(fecha: string, n: number): string {
  const [y, m, d] = fecha.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function fechaChile(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: "America/Santiago" });
}

const FECHA_OK = /^\d{4}-\d{2}-\d{2}$/;

// ---------------- filtros ----------------
interface Filtro {
  columna: string;
  op: string;
  valor?: string;
}

// deno-lint-ignore no-explicit-any
function aplicarFiltros(q: any, filtros: Filtro[] | undefined): any {
  for (const f of filtros ?? []) {
    const col = String(f?.columna ?? "");
    if (!NOMBRE_OK.test(col)) throw new Error(`Columna no valida: ${col}`);
    const op = String(f?.op ?? "eq");
    const v = f?.valor === undefined || f?.valor === null ? "" : String(f.valor);
    switch (op) {
      case "eq": q = q.eq(col, v); break;
      case "neq": q = q.neq(col, v); break;
      case "gt": q = q.gt(col, v); break;
      case "gte": q = q.gte(col, v); break;
      case "lt": q = q.lt(col, v); break;
      case "lte": q = q.lte(col, v); break;
      case "contiene": q = q.ilike(col, `%${v.replace(/[%_]/g, "")}%`); break;
      case "en_lista": q = q.in(col, v.split(",").map((x) => x.trim()).filter(Boolean)); break;
      case "es_nulo": q = q.is(col, null); break;
      case "no_nulo": q = q.not(col, "is", null); break;
      case "dia_chile": {
        if (!FECHA_OK.test(v)) throw new Error("dia_chile necesita una fecha AAAA-MM-DD");
        q = q.gte(col, inicioDiaChile(v).toISOString()).lt(col, inicioDiaChile(sumarDias(v, 1)).toISOString());
        break;
      }
      case "desde_dia_chile": {
        if (!FECHA_OK.test(v)) throw new Error("desde_dia_chile necesita una fecha AAAA-MM-DD");
        q = q.gte(col, inicioDiaChile(v).toISOString());
        break;
      }
      case "hasta_dia_chile": {
        if (!FECHA_OK.test(v)) throw new Error("hasta_dia_chile necesita una fecha AAAA-MM-DD (incluida)");
        q = q.lt(col, inicioDiaChile(sumarDias(v, 1)).toISOString());
        break;
      }
      default: throw new Error(`Operador no valido: ${op}`);
    }
  }
  return q;
}

function tablaValida(t: unknown): string {
  const tabla = String(t ?? "");
  if (!TABLAS_OK.has(tabla)) throw new Error(`Tabla no disponible: ${tabla}. Tablas: ${TABLAS.join(", ")}`);
  return tabla;
}

// ---------------- nombres de trabajadores y productos ----------------
async function directorio(admin: SupabaseClient): Promise<Map<string, string>> {
  const { data } = await admin.from("ingreso_profiles").select("id, full_name");
  return new Map(((data ?? []) as { id: string; full_name: string }[]).map((p) => [p.id, p.full_name]));
}

async function nombresProductos(admin: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const unicos = [...new Set(ids.filter(Boolean))].slice(0, 500);
  if (unicos.length === 0) return new Map();
  const mapa = new Map<string, string>();
  for (let i = 0; i < unicos.length; i += 100) {
    const { data } = await admin.from("ingreso_productos").select("id, nombre").in("id", unicos.slice(i, i + 100));
    for (const p of (data ?? []) as { id: string; nombre: string }[]) mapa.set(p.id, p.nombre);
  }
  return mapa;
}

function recortar(v: unknown): unknown {
  if (typeof v === "string" && v.length > 300) return v.slice(0, 300) + "…";
  return v;
}

// ---------------- acciones ----------------
// deno-lint-ignore no-explicit-any
async function consultar(admin: SupabaseClient, a: any) {
  const tabla = tablaValida(a?.tabla);
  const cols = String(a?.columnas ?? "*").split(",").map((c) => c.trim()).filter(Boolean);
  for (const c of cols) if (c !== "*" && !NOMBRE_OK.test(c)) throw new Error(`Columna no valida: ${c}`);
  const limite = Math.min(Math.max(Number(a?.limite) || 25, 1), 200);
  let q = admin.from(tabla).select(cols.join(","), { count: "exact" });
  q = aplicarFiltros(q, a?.filtros);
  if (a?.orden) {
    const orden = String(a.orden);
    if (!NOMBRE_OK.test(orden)) throw new Error(`Columna de orden no valida: ${orden}`);
    q = q.order(orden, { ascending: !a?.descendente });
  }
  const { data, error, count } = await q.limit(limite);
  if (error) throw new Error(error.message);
  const filas = (data ?? []) as Record<string, unknown>[];
  const dir = await directorio(admin);
  const prods = await nombresProductos(admin, filas.map((f) => String(f.producto_id ?? "")));
  const enriquecidas = filas.map((f) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(f)) {
      out[k] = recortar(v);
      if (COLS_PERSONA.has(k) && typeof v === "string") out[`${k}_nombre`] = dir.get(v) ?? null;
      if (k === "producto_id" && typeof v === "string") out.producto_nombre = prods.get(v) ?? null;
      if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) out[`${k}_chile`] = new Date(v).toLocaleString("es-CL", { timeZone: "America/Santiago" });
    }
    return out;
  });
  let texto = JSON.stringify(enriquecidas);
  let mostradas = enriquecidas.length;
  while (texto.length > 24000 && mostradas > 1) {
    mostradas = Math.floor(mostradas / 2);
    texto = JSON.stringify(enriquecidas.slice(0, mostradas));
  }
  return { total_que_cumplen: count ?? filas.length, mostradas, filas: enriquecidas.slice(0, mostradas) };
}

// deno-lint-ignore no-explicit-any
async function resumir(admin: SupabaseClient, a: any) {
  const tabla = tablaValida(a?.tabla);
  const operacion = String(a?.operacion ?? "contar");
  if (!["contar", "sumar", "promedio", "minimo", "maximo"].includes(operacion)) throw new Error("operacion no valida");
  const columna = a?.columna ? String(a.columna) : "";
  if (operacion !== "contar" && !NOMBRE_OK.test(columna)) throw new Error("Falta la columna a calcular");
  let grupoTipo: "nada" | "col" | "dia" | "mes" = "nada";
  let grupoCol = "";
  if (a?.agrupar_por) {
    const g = String(a.agrupar_por);
    const m = /^(dia|mes):([a-z_][a-z0-9_]*)$/.exec(g);
    if (m) { grupoTipo = m[1] as "dia" | "mes"; grupoCol = m[2]; }
    else if (NOMBRE_OK.test(g)) { grupoTipo = "col"; grupoCol = g; }
    else throw new Error("agrupar_por no valido");
  }
  const sel = [...new Set([columna, grupoCol].filter(Boolean))];
  const filas: Record<string, unknown>[] = [];
  for (let desde = 0; desde < 50000; desde += 1000) {
    let q = admin.from(tabla).select(sel.length ? sel.join(",") : "*");
    q = aplicarFiltros(q, a?.filtros);
    const { data, error } = await q.range(desde, desde + 999);
    if (error) throw new Error(error.message);
    const lote = (data ?? []) as Record<string, unknown>[];
    filas.push(...lote);
    if (lote.length < 1000) break;
  }
  const grupos = new Map<string, number[]>();
  for (const f of filas) {
    let clave = "total";
    if (grupoTipo !== "nada") {
      const v = f[grupoCol];
      if (grupoTipo === "col") clave = v === null || v === undefined ? "(vacio)" : String(v);
      else if (typeof v === "string" && v) {
        const dia = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fechaChile(new Date(v));
        clave = grupoTipo === "dia" ? dia : dia.slice(0, 7);
      } else clave = "(vacio)";
    }
    const lista = grupos.get(clave) ?? [];
    lista.push(operacion === "contar" ? 1 : Number(f[columna] ?? 0) || 0);
    grupos.set(clave, lista);
  }
  const calc = (xs: number[]) => {
    if (operacion === "contar") return xs.length;
    if (xs.length === 0) return 0;
    if (operacion === "sumar") return Math.round(xs.reduce((s, x) => s + x, 0) * 100) / 100;
    if (operacion === "promedio") return Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 100) / 100;
    if (operacion === "minimo") return Math.min(...xs);
    return Math.max(...xs);
  };
  let nombres = new Map<string, string>();
  if (grupoTipo === "col" && COLS_PERSONA.has(grupoCol)) nombres = await directorio(admin);
  if (grupoTipo === "col" && grupoCol === "producto_id") nombres = await nombresProductos(admin, [...grupos.keys()]);
  let resultado = [...grupos.entries()].map(([clave, xs]) => ({
    grupo: nombres.get(clave) ?? clave,
    valor: calc(xs),
    filas: xs.length,
  }));
  if (grupoTipo === "dia" || grupoTipo === "mes") resultado.sort((x, y) => (x.grupo < y.grupo ? -1 : 1));
  else resultado.sort((x, y) => y.valor - x.valor);
  const limiteGrupos = Math.min(Math.max(Number(a?.limite_grupos) || 40, 1), 120);
  const totalGrupos = resultado.length;
  resultado = resultado.slice(0, limiteGrupos);
  return {
    operacion, columna: columna || null, filas_analizadas: filas.length,
    limite_alcanzado: filas.length >= 50000, total_grupos: totalGrupos, resultado,
  };
}

// Ventas con la MISMA regla que usa la app para la meta semanal (ingreso_venta_semana):
// arqueos (el ultimo de cada trabajador, dia y turno) + deudas cobradas + pedidos online pagados y entregados.
// deno-lint-ignore no-explicit-any
async function ventasPeriodo(admin: SupabaseClient, a: any) {
  const hoy = fechaChile(new Date());
  const desde = FECHA_OK.test(String(a?.desde ?? "")) ? String(a.desde) : hoy;
  const hasta = FECHA_OK.test(String(a?.hasta ?? "")) ? String(a.hasta) : desde;
  if (hasta < desde) throw new Error("hasta debe ser igual o posterior a desde");
  const venta = async (d1: string, d2: string) => {
    const { data, error } = await admin.rpc("ingreso_venta_semana", { p_start: d1, p_end: d2 });
    if (error) throw new Error(error.message);
    return Number(data ?? 0);
  };
  const dias: string[] = [];
  for (let d = desde; d <= hasta && dias.length < 93; d = sumarDias(d, 1)) dias.push(d);
  // Pedidos de la tienda entregados en el periodo (por tandas: Supabase entrega hasta 1.000 filas por consulta).
  const leerPedidos = async () => {
    const filas: { total: number; metodo_pago: string | null }[] = [];
    for (let i = 0; i < 30000; i += 1000) {
      const { data, error } = await admin.from("ingreso_pedidos_tienda").select("total, metodo_pago")
        .eq("estado", "entregado")
        .gte("entregado_at", inicioDiaChile(desde).toISOString())
        .lt("entregado_at", inicioDiaChile(sumarDias(hasta, 1)).toISOString())
        .order("entregado_at")
        .range(i, i + 999);
      if (error) throw new Error(error.message);
      filas.push(...((data ?? []) as { total: number; metodo_pago: string | null }[]));
      if (!data || data.length < 1000) break;
    }
    return filas;
  };
  const [total, porDia, pedidos] = await Promise.all([
    venta(desde, hasta),
    a?.por_dia && dias.length <= 62 ? Promise.all(dias.map(async (d) => ({ dia: d, venta: await venta(d, d) }))) : Promise.resolve(null),
    leerPedidos(),
  ]);
  const porMetodo: Record<string, { pedidos: number; total: number }> = {};
  for (const p of pedidos) {
    const m = p.metodo_pago ?? "sin_metodo";
    porMetodo[m] ??= { pedidos: 0, total: 0 };
    porMetodo[m].pedidos++;
    porMetodo[m].total += Number(p.total) || 0;
  }
  return {
    desde, hasta,
    venta_total: total,
    regla: "Venta = arqueos de caja + deudas cobradas + pedidos online (Flow) pagados y entregados. Es la misma cifra que usa la app para la meta semanal.",
    venta_por_dia: porDia,
    pedidos_tienda_entregados_por_metodo: porMetodo,
  };
}

// Productos mas vendidos (o cuanto se vendio de un producto) en los pedidos entregados de la app entre dos fechas.
function sinTildes(t: string): string {
  return t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// deno-lint-ignore no-explicit-any
async function masVendidos(admin: SupabaseClient, a: any) {
  const hoy = fechaChile(new Date());
  const desde = FECHA_OK.test(String(a?.desde ?? "")) ? String(a.desde) : hoy;
  const hasta = FECHA_OK.test(String(a?.hasta ?? "")) ? String(a.hasta) : desde;
  const limite = Math.min(Math.max(Number(a?.limite) || 15, 1), 60);
  const buscado = sinTildes(String(a?.producto ?? "").trim());
  const ordenarPor = a?.ordenar_por === "unidades" ? "unidades" : "ingresos";

  const ids: string[] = [];
  for (let i = 0; i < 30000; i += 1000) {
    const { data, error } = await admin.from("ingreso_pedidos_tienda").select("id")
      .eq("estado", "entregado")
      .gte("entregado_at", inicioDiaChile(desde).toISOString())
      .lt("entregado_at", inicioDiaChile(sumarDias(hasta, 1)).toISOString())
      .order("entregado_at")
      .range(i, i + 999);
    if (error) throw new Error(error.message);
    ids.push(...((data ?? []) as { id: string }[]).map((p) => p.id));
    if (!data || data.length < 1000) break;
  }

  type Item = { producto_id: string | null; nombre_producto: string; cantidad: number; subtotal: number; es_peso: boolean };
  const items: Item[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const { data, error } = await admin.from("ingreso_pedidos_tienda_items")
      .select("producto_id, nombre_producto, cantidad, subtotal, es_peso")
      .in("pedido_id", ids.slice(i, i + 50))
      .range(0, 999);
    if (error) throw new Error(error.message);
    items.push(...((data ?? []) as Item[]));
  }

  const porProducto = new Map<string, { producto: string; unidades: number; gramos: number; ingresos: number; veces: number }>();
  for (const it of items) {
    if (buscado && !sinTildes(it.nombre_producto ?? "").includes(buscado)) continue;
    const clave = it.producto_id ?? `nombre:${it.nombre_producto}`;
    const fila = porProducto.get(clave) ?? { producto: it.nombre_producto, unidades: 0, gramos: 0, ingresos: 0, veces: 0 };
    if (it.es_peso) fila.gramos += Number(it.cantidad) || 0;
    else fila.unidades += Number(it.cantidad) || 0;
    fila.ingresos += Number(it.subtotal) || 0;
    fila.veces++;
    porProducto.set(clave, fila);
  }
  const lista = [...porProducto.values()].sort((x, y) =>
    ordenarPor === "unidades" ? y.unidades + y.gramos / 1000 - (x.unidades + x.gramos / 1000) : y.ingresos - x.ingresos
  );
  return {
    desde, hasta,
    pedidos_entregados: ids.length,
    productos_distintos: lista.length,
    nota: "Cuenta los pedidos de la tienda online y los pedidos manuales de la app que se entregaron en esas fechas. No incluye ventas en caja sin pedido en la app. 'gramos' es para productos por peso.",
    productos: lista.slice(0, limite).map((p) => ({ ...p, ingresos: Math.round(p.ingresos) })),
  };
}

async function guia(admin: SupabaseClient, tema: unknown) {
  const { data, error } = await admin.from("ingreso_guia_app").select("seccion, contenido, orden").order("orden");
  if (error) throw new Error(error.message);
  let filas = (data ?? []) as { seccion: string; contenido: string }[];
  const t = String(tema ?? "").trim().toLowerCase();
  if (t) {
    const coinciden = filas.filter((f) => `${f.seccion} ${f.contenido}`.toLowerCase().includes(t));
    if (coinciden.length) filas = coinciden;
  }
  return { secciones: filas.map((f) => ({ seccion: f.seccion, contenido: String(f.contenido).slice(0, 4000) })) };
}

async function contexto(admin: SupabaseClient) {
  const ahora = new Date();
  const [perfiles, categorias, horario, excepcion] = await Promise.all([
    admin.from("ingreso_profiles").select("id, full_name, role, active, pay_frequency").order("full_name"),
    admin.from("ingreso_productos").select("categoria").eq("active", true).limit(5000),
    admin.from("ingreso_horario_tienda").select("dow, abre, cierra, cerrado").order("dow"),
    admin.from("ingreso_horario_excepciones").select("fecha, abre, cierra, cerrado").gte("fecha", fechaChile(ahora)).order("fecha").limit(10),
  ]);
  const cats = new Map<string, number>();
  for (const p of (categorias.data ?? []) as { categoria: string | null }[]) {
    const c = (p.categoria ?? "").replace(/\s+/g, " ").trim();
    if (c) cats.set(c, (cats.get(c) ?? 0) + 1);
  }
  return {
    ahora_chile: ahora.toLocaleString("es-CL", { timeZone: "America/Santiago", weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }),
    fecha_hoy_chile: fechaChile(ahora),
    trabajadores: perfiles.data ?? [],
    categorias: [...cats.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} (${n})`),
    horario_semana: horario.data ?? [],
    cambios_de_horario_proximos: excepcion.data ?? [],
  };
}

async function crearPermisoVoz(admin: SupabaseClient) {
  const { data: clave, error } = await admin.rpc("ingreso_get_gemini_key");
  if (error || !clave) throw new Error("La clave de Gemini no esta disponible");
  const ahora = Date.now();
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/auth_tokens", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": clave as string },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(ahora + 35 * 60 * 1000).toISOString(),
      newSessionExpireTime: new Date(ahora + 2 * 60 * 1000).toISOString(),
    }),
  });
  if (!res.ok) throw new Error(`Gemini no entrego el permiso (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const body = await res.json();
  return { token: body?.name as string, modelo: MODELO_LIVE };
}

// Limite simple por usuario (por instancia), para que un error no dispare miles de llamadas.
const usos = new Map<string, number[]>();
function permitido(clave: string, max: number, ventanaMs: number): boolean {
  const ahora = Date.now();
  const recientes = (usos.get(clave) ?? []).filter((t) => ahora - t < ventanaMs);
  if (recientes.length >= max) return false;
  recientes.push(ahora);
  usos.set(clave, recientes);
  return true;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token) return json({ error: "No autorizado" }, 401);
    const { data: userData, error: userError } = await admin.auth.getUser(token);
    if (userError || !userData?.user) return json({ error: "No autorizado" }, 401);
    const uid = userData.user.id;
    const { data: perfil } = await admin.from("ingreso_profiles").select("role").eq("id", uid).single();
    if (!perfil || perfil.role !== "admin") return json({ error: "Solo el administrador puede usar la llamada" }, 403);

    const body = await req.json().catch(() => ({}));
    const accion = String(body?.accion ?? "");

    if (accion === "token") {
      if (!permitido(`${uid}:token`, 40, 60 * 60 * 1000)) return json({ error: "Demasiadas conexiones seguidas. Espera unos minutos." }, 429);
      return json(await crearPermisoVoz(admin));
    }
    if (!permitido(`${uid}:datos`, 400, 10 * 60 * 1000)) return json({ error: "Demasiadas consultas seguidas. Espera un momento." }, 429);
    if (accion === "contexto") return json(await contexto(admin));
    if (accion === "consultar_datos") return json(await consultar(admin, body?.args));
    if (accion === "resumir_datos") return json(await resumir(admin, body?.args));
    if (accion === "guia_de_la_app") return json(await guia(admin, body?.args?.tema));
    if (accion === "ventas_periodo") return json(await ventasPeriodo(admin, body?.args));
    if (accion === "productos_mas_vendidos") return json(await masVendidos(admin, body?.args));
    return json({ error: "Accion no valida" }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});
