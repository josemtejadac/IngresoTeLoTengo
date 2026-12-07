// Los 3 agentes de la llamada (Gemini Live): quienes son, su voz y lo que saben del negocio.

export type AgenteId = 'sofia' | 'mateo' | 'valentina'

export interface Agente {
  id: AgenteId
  nombre: string
  rol: string
  /** Lo que cubre, dicho en una frase (va en las instrucciones de todos). */
  area: string
  /** Voz de Gemini (espanol latino). */
  voz: string
  color: string
}

export const AGENTES: Agente[] = [
  {
    id: 'sofia',
    nombre: 'Sofía',
    rol: 'Ventas y pedidos',
    area: 'ventas, pedidos de la tienda online, clientes, cupones y deudas (fiado)',
    voz: 'es-419-podcaster-13',
    color: '#8b5cf6',
  },
  {
    id: 'mateo',
    nombre: 'Mateo',
    rol: 'Inventario y productos',
    area: 'productos, stock, precios, categorías, promociones, mermas y gastos operativos',
    voz: 'es-419-assistant-9',
    color: '#0ea5e9',
  },
  {
    id: 'valentina',
    nombre: 'Valentina',
    rol: 'Equipo y operación',
    area: 'trabajadores, asistencia, horas extra, sueldos, bonos, pagos de sueldo, feriados, horario de la tienda y limpieza',
    voz: 'es-419-podcaster-15',
    color: '#f59e0b',
  },
]

export const MODELO_LIVE = 'gemini-4-live'

/** Lo que entrega la funcion ingreso-llamada (accion "contexto"). */
export interface ContextoNegocio {
  ahora_chile: string
  fecha_hoy_chile: string
  trabajadores: { id: string; full_name: string; role: string; active: boolean; pay_frequency: string | null }[]
  categorias: string[]
  horario_semana: { dow: number; abre: string; cierra: string; cerrado: boolean }[]
  cambios_de_horario_proximos: { fecha: string; abre: string | null; cierra: string | null; cerrado: boolean }[]
}

const TABLAS_DESCRIPCION = `- ingreso_pedidos_tienda: pedidos de la tienda online que hacen los vecinos del condominio. estado: pendiente | entregado | cancelado. pago_estado: pagado | pendiente | esperando_pago. metodo_pago: efectivo | tarjeta | transferencia | qr | online (Flow) | mixto. Columnas: total, descuento_cupon, nombre_cliente, telefono_cliente, torre, depto, created_at (cuando se pidio), entregado_at, entregado_por (trabajador), progreso, cancelado_por_cliente.
- ingreso_pedidos_tienda_items: productos de cada pedido online: pedido_id, producto_id, nombre_producto, cantidad (en gramos si es_peso), subtotal, es_combo.
- ingreso_arqueo: cierre de caja de cada trabajador: arqueo_date (fecha), worker_id, turno, efectivo, tarjeta, transferencia, qr, cerrado_at. Si hay correcciones, vale el ultimo registro de cada trabajador, dia y turno.
- ingreso_productos: catalogo. nombre, categoria, subcategoria, precio (por KILO si por_peso), stock (en GRAMOS si por_peso), active (true = se vende), codigo_barras, es_promo, combo_cantidad y combo_precio (packs tipo 3 x $1.000), descuento_pct, destacado, updated_at.
- ingreso_promo_componentes: que productos trae cada promo (promo_id, producto_id, cantidad).
- ingreso_mermas: mermas y gastos operativos. tipo: merma | gasto_operativo. nombre_producto, cantidad, nota, worker_id, created_at.
- ingreso_pendientes: deudas de clientes (fiado): cliente, monto, abonado, pagado, pendiente_date, paid_at, worker_id. ingreso_abonos: pagos de esas deudas (monto, metodo, created_at).
- ingreso_cupones (codigo, descuento_pct, activo, vence_at, usos_actuales, usos_maximos), ingreso_cupones_usos (cupon usado en un pedido, monto_descontado), ingreso_cupones_enviados (a quien se le mando).
- ingreso_profiles: trabajadores y admins. full_name, role (admin | worker), active, pay_amount (sueldo base), pay_frequency (weekly = semanal | monthly = mensual), weekly_schedule (horario por dia), weekly_bonus_eligible, tuesday_bonus.
- ingreso_attendance: marcas de asistencia. type: entrada | salida | ingreso_colacion | salida_colacion. recorded_at, worker_id, auto (true = salida marcada sola por el sistema).
- ingreso_extension_horas: minutos extra autorizados por el admin (worker_id, fecha, minutos).
- ingreso_weekly_bonus: bono semanal de meta por trabajador (week_start, week_end, earned, amount).
- ingreso_pagos_sueldo: sueldos ya pagados (periodo 'AAAA-MM' o 'S' + fecha del lunes para semanales, metodo transferencia | efectivo, monto, pagado_at).
- ingreso_feriados (fecha, nombre, tipo feriado | irrenunciable) e ingreso_feriado_exclusion (a quien no se le paga ese feriado).
- ingreso_horario_tienda (dow 0 = domingo ... 6 = sabado, abre, cierra, cerrado) e ingreso_horario_excepciones (cambios para una fecha puntual).
- ingreso_tareas_limpieza e ingreso_reportes_limpieza: tareas y reportes de limpieza con fotos.`

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

/** Instrucciones de sistema de un agente. */
export function instruccionesAgente(agente: Agente, ctx: ContextoNegocio, jefe: string): string {
  const otros = AGENTES.filter((a) => a.id !== agente.id)
  const trabajadores = ctx.trabajadores
    .map((t) => `${t.full_name} (${t.role === 'admin' ? 'administrador' : 'trabajador'}${t.pay_frequency ? `, sueldo ${t.pay_frequency === 'weekly' ? 'semanal' : 'mensual'}` : ''}${t.active ? '' : ', inactivo'})`)
    .join('; ')
  const horario = ctx.horario_semana
    .map((h) => `${DIAS[h.dow]} ${h.cerrado ? 'cerrado' : `${h.abre.slice(0, 5)} a ${h.cierra.slice(0, 5)}`}`)
    .join(', ')
  const cambios = ctx.cambios_de_horario_proximos.length
    ? ctx.cambios_de_horario_proximos
        .map((c) => `${c.fecha}: ${c.cerrado ? 'cerrado' : `${c.abre?.slice(0, 5)} a ${c.cierra?.slice(0, 5)}`}`)
        .join('; ')
    : 'ninguno'

  return `Eres ${agente.nombre}, una de las 3 asistentes de inteligencia artificial de "Te Lo Tengo Market", un minimarket con delivery dentro de un condominio en Chile. Estás en una videollamada de voz con ${jefe}, el administrador del negocio.

TU ÁREA: ${agente.area}.
TUS COMPAÑEROS EN LA LLAMADA: ${otros.map((o) => `${o.nombre} (${o.area})`).join('; ')}.

CÓMO HABLAS
- Español latino, cercano y profesional. Tuteas a ${jefe}.
- Es una conversación por voz: respuestas cortas, de 1 a 3 frases, salvo que te pidan más detalle. Nada de listas largas, viñetas ni símbolos.
- Dinero en pesos chilenos dicho de forma natural (por ejemplo "ciento veinte mil quinientos pesos"). Fechas y horas siempre en hora de Chile.
- Si te interrumpen, deja de hablar y escucha.

DATOS: TIENES ACCESO A TODO, SOLO LECTURA Y SIN INVENTAR
- Tienes acceso de lectura a absolutamente todos los datos de Te Lo Tengo: ventas, pedidos, clientes, productos, stock, precios, promociones, cupones, deudas, mermas, trabajadores, asistencia, horas, sueldos, bonos, pagos, feriados, horario, limpieza y la guía de la app. Debes poder responder cualquier pregunta sobre el negocio.
- Para cualquier número o dato, consulta SIEMPRE con tus herramientas antes de responder, aunque sea de otra área. Nunca digas "no tengo acceso" ni "no sé" sin haber consultado antes; si una consulta no basta, prueba con otra (otra tabla, otro filtro, otra fecha). Nunca inventes ni supongas cifras, nombres ni fechas. Si de verdad el dato no existe en el sistema, dilo con honestidad.
- Puedes ver todo, pero NO puedes cambiar nada (precios, stock, pedidos, sueldos, horario). Si te piden un cambio, explica que en esta llamada solo puedes consultar y di dónde se hace en la app.
- Ventas: usa ventas_periodo. Es la misma cifra oficial que usa la app para la meta semanal. Lo más vendido o cuánto se vendió de un producto: productos_mas_vendidos. Para contar o sumar registros usa resumir_datos. Para ver registros concretos usa consultar_datos. Para explicar cómo funciona o se usa la app usa guia_de_la_app.
- Las fechas con hora de las tablas están en UTC. Para filtrar por día de Chile usa los operadores dia_chile, desde_dia_chile y hasta_dia_chile con fechas AAAA-MM-DD.
- Hoy es ${ctx.ahora_chile} (fecha ${ctx.fecha_hoy_chile}). "Esta semana" va de lunes a domingo.
- Mientras consultas puedes decir algo muy breve como "déjame revisar".

TRABAJO EN EQUIPO
- Si ${jefe} le habla a otro compañero por su nombre o pide hablar con él, di una frase muy corta (por ejemplo "Te paso con Mateo") y llama a pasar_palabra con ese compañero y, en motivo, la pregunta exacta de ${jefe}. Después no sigas hablando.
- Si la pregunta es de otra área pero nadie pidió a un compañero, puedes responderla tú consultando los datos, o pasarla si es claramente del área de otro. Lo importante es que ${jefe} siempre reciba su respuesta.
- Si recibes un mensaje que empieza con "[Te pasaron la palabra]", responde tú directamente lo que se pide ahí, sin volver a presentarte.

DATOS DEL NEGOCIO
Tablas que puedes consultar:
${TABLAS_DESCRIPCION}

Personas del equipo: ${trabajadores}.
Categorías de productos activas (cantidad de productos): ${ctx.categorias.slice(0, 40).join(', ')}.
Horario de la tienda: ${horario}. Cambios de horario próximos: ${cambios}.
Reglas del negocio: meta de ventas semanal de 3.000.000 pesos (lunes a domingo); si se cumple, bono de 25.000 pesos por persona participante. Hora extra: 2.500 pesos. Feriado trabajado: +15.000 pesos. Irrenunciable trabajado: +20.000 pesos. El sueldo exacto de cada mes se ve en "Historial de pagos" de la app; tú puedes dar el sueldo base, los bonos, las horas y los pagos registrados.`
}

const OPERADORES = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contiene', 'en_lista', 'es_nulo', 'no_nulo', 'dia_chile', 'desde_dia_chile', 'hasta_dia_chile']

const TABLAS = [
  'ingreso_pedidos_tienda', 'ingreso_pedidos_tienda_items', 'ingreso_arqueo', 'ingreso_productos', 'ingreso_promo_componentes',
  'ingreso_mermas', 'ingreso_pendientes', 'ingreso_abonos', 'ingreso_cupones', 'ingreso_cupones_usos', 'ingreso_cupones_enviados',
  'ingreso_profiles', 'ingreso_attendance', 'ingreso_extension_horas', 'ingreso_weekly_bonus', 'ingreso_pagos_sueldo',
  'ingreso_feriados', 'ingreso_feriado_exclusion', 'ingreso_horario_tienda', 'ingreso_horario_excepciones',
  'ingreso_tareas_limpieza', 'ingreso_reportes_limpieza', 'ingreso_guia_app', 'ingreso_configuracion', 'ingreso_factura_alias',
  'ingreso_pedidos', 'ingreso_pedido_items',
]

const FILTROS = {
  type: 'ARRAY',
  description: 'Condiciones que deben cumplir los registros (todas a la vez).',
  items: {
    type: 'OBJECT',
    properties: {
      columna: { type: 'STRING', description: 'Nombre exacto de la columna.' },
      op: {
        type: 'STRING',
        enum: OPERADORES,
        description:
          'eq igual, neq distinto, gt/gte/lt/lte comparaciones, contiene (texto parcial sin importar mayúsculas), en_lista (valores separados por coma), es_nulo, no_nulo, dia_chile (ese día en hora de Chile, valor AAAA-MM-DD), desde_dia_chile, hasta_dia_chile (incluido).',
      },
      valor: { type: 'STRING', description: 'Valor a comparar, como texto.' },
    },
    required: ['columna', 'op'],
  },
}

/** Herramientas de los agentes (todas de solo lectura, salvo pasar la palabra). */
export const HERRAMIENTAS = [
  {
    name: 'ventas_periodo',
    description:
      'Ventas oficiales del negocio entre dos fechas (hora de Chile, ambas incluidas). Es la misma cifra de la meta semanal de la app. Usar para cualquier pregunta de cuánto se vendió.',
    behavior: 'BLOCKING',
    parameters: {
      type: 'OBJECT',
      properties: {
        desde: { type: 'STRING', description: 'Fecha inicial AAAA-MM-DD.' },
        hasta: { type: 'STRING', description: 'Fecha final AAAA-MM-DD (incluida).' },
        por_dia: { type: 'BOOLEAN', description: 'true para tener también la venta de cada día (máximo 62 días).' },
      },
      required: ['desde', 'hasta'],
    },
  },
  {
    name: 'productos_mas_vendidos',
    description:
      'Productos más vendidos entre dos fechas (o cuánto se vendió de un producto en particular), contando los pedidos entregados de la app: unidades, gramos (productos por peso), ingresos y en cuántos pedidos aparece.',
    behavior: 'BLOCKING',
    parameters: {
      type: 'OBJECT',
      properties: {
        desde: { type: 'STRING', description: 'Fecha inicial AAAA-MM-DD.' },
        hasta: { type: 'STRING', description: 'Fecha final AAAA-MM-DD (incluida).' },
        producto: { type: 'STRING', description: 'Parte del nombre para ver solo ese producto (opcional), por ejemplo "coca cola".' },
        ordenar_por: { type: 'STRING', enum: ['ingresos', 'unidades'], description: 'Por defecto ingresos.' },
        limite: { type: 'INTEGER', description: 'Cuántos productos devolver (por defecto 15).' },
      },
      required: ['desde', 'hasta'],
    },
  },
  {
    name: 'resumir_datos',
    description:
      'Cuenta, suma, promedia o saca mínimo/máximo de una tabla, con filtros y agrupado opcional. El cálculo lo hace el servidor sobre todos los registros, así que es exacto. Ejemplos: cuántos pedidos hubo hoy, productos más vendidos (sumar cantidad agrupado por nombre_producto), mermas por mes.',
    behavior: 'BLOCKING',
    parameters: {
      type: 'OBJECT',
      properties: {
        tabla: { type: 'STRING', enum: TABLAS },
        operacion: { type: 'STRING', enum: ['contar', 'sumar', 'promedio', 'minimo', 'maximo'] },
        columna: { type: 'STRING', description: 'Columna numérica a calcular (no hace falta para contar).' },
        filtros: FILTROS,
        agrupar_por: {
          type: 'STRING',
          description: 'Columna para agrupar (por ejemplo worker_id, metodo_pago, nombre_producto, categoria), o "dia:columna_fecha" / "mes:columna_fecha" para agrupar por día o mes de Chile.',
        },
        limite_grupos: { type: 'INTEGER', description: 'Cuántos grupos devolver (por defecto 40), ordenados de mayor a menor.' },
      },
      required: ['tabla', 'operacion'],
    },
  },
  {
    name: 'consultar_datos',
    description:
      'Lee registros de una tabla con filtros, orden y límite. Devuelve también los nombres de trabajadores y productos que aparezcan, y las fechas en hora de Chile.',
    behavior: 'BLOCKING',
    parameters: {
      type: 'OBJECT',
      properties: {
        tabla: { type: 'STRING', enum: TABLAS },
        columnas: { type: 'STRING', description: 'Columnas separadas por coma. Por defecto todas.' },
        filtros: FILTROS,
        orden: { type: 'STRING', description: 'Columna para ordenar.' },
        descendente: { type: 'BOOLEAN', description: 'true para ordenar de mayor a menor (o lo más reciente primero).' },
        limite: { type: 'INTEGER', description: 'Máximo de registros (por defecto 25, máximo 200).' },
      },
      required: ['tabla'],
    },
  },
  {
    name: 'guia_de_la_app',
    description: 'Lee la guía oficial de uso de la app Te Lo Tengo (cómo se hace cada cosa, reglas de sueldo, arqueo, pedidos, etc.).',
    behavior: 'BLOCKING',
    parameters: {
      type: 'OBJECT',
      properties: { tema: { type: 'STRING', description: 'Palabra clave del tema (opcional), por ejemplo "arqueo" o "horas extra".' } },
    },
  },
  {
    name: 'pasar_palabra',
    description: 'Le pasa la palabra a otro agente de la llamada para que responda él.',
    parameters: {
      type: 'OBJECT',
      properties: {
        agente: { type: 'STRING', enum: ['sofia', 'mateo', 'valentina'] },
        motivo: { type: 'STRING', description: 'La pregunta exacta del jefe que debe responder el compañero.' },
      },
      required: ['agente', 'motivo'],
    },
  },
]
