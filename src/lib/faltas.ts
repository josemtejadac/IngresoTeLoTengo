import { supabase } from './supabase'

/** Una falta: el trabajador no vino un dia que le tocaba. La marca el admin. */
export interface Falta {
  id: string
  worker_id: string
  fecha: string
  created_at: string
}

/**
 * Fechas (AAAA-MM-DD) en que falto el trabajador, entre dos fechas (ambas incluidas).
 * Si la tabla todavia no existe, devuelve vacio: el sueldo se sigue calculando como siempre.
 */
export async function loadFechasFalta(workerId: string, desde: string, hasta: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('ingreso_faltas')
    .select('fecha')
    .eq('worker_id', workerId)
    .gte('fecha', desde)
    .lte('fecha', hasta)
  if (error) return []
  return ((data as { fecha: string }[]) ?? []).map((f) => f.fecha)
}

/** Faltas de todos desde una fecha (para el panel del admin). Lanza error si la tabla no existe. */
export async function loadFaltasDesde(desde: string): Promise<Falta[]> {
  const { data, error } = await supabase
    .from('ingreso_faltas')
    .select('id, worker_id, fecha, created_at')
    .gte('fecha', desde)
    .order('fecha', { ascending: false })
  if (error) throw error
  return (data as Falta[]) ?? []
}

export async function marcarFalta(workerId: string, fecha: string): Promise<void> {
  const { error } = await supabase.from('ingreso_faltas').insert({ worker_id: workerId, fecha })
  if (error) {
    if (error.code === '23505') throw new Error('Esa falta ya estaba marcada.')
    throw error
  }
}

export async function quitarFalta(id: string): Promise<void> {
  const { error } = await supabase.from('ingreso_faltas').delete().eq('id', id)
  if (error) throw error
}

/** "vie 04/12" para mostrar una fecha AAAA-MM-DD. */
export function fechaCorta(fecha: string): string {
  const d = new Date(`${fecha}T12:00:00`)
  const dia = d.toLocaleDateString('es-CL', { weekday: 'short' }).replace(/[.,]/g, '')
  return `${dia} ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`
}
