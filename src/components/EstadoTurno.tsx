import { useEffect, useState } from 'react'
import type { Attendance } from '../types'

const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false })

const esHoy = (iso: string) => new Date(iso).toDateString() === new Date().toDateString()

function duracion(ms: number) {
  const min = Math.max(0, Math.floor(ms / 60000))
  const h = Math.floor(min / 60)
  return h > 0 ? `${h} h ${min % 60} min` : `${min} min`
}

/** Franja del encabezado del trabajador: si esta en turno, en colacion o fuera. Solo muestra, no marca nada. */
export function EstadoTurno({ ultimo }: { ultimo: Attendance | null }) {
  const [ahora, setAhora] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setAhora(Date.now()), 30000)
    return () => clearInterval(id)
  }, [])

  let clase = 'estado-turno fuera'
  let texto = <>Fuera de turno · marca tu entrada al llegar</>
  let reloj: string | null = null

  if (ultimo?.type === 'entrada') {
    clase = 'estado-turno en-turno'
    texto = esHoy(ultimo.recorded_at) ? (
      <>
        En turno desde las <b>{hora(ultimo.recorded_at)}</b>
      </>
    ) : (
      <>
        En turno desde el <b>{new Date(ultimo.recorded_at).toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit' })}</b>
      </>
    )
    const ms = ahora - new Date(ultimo.recorded_at).getTime()
    if (ms >= 0 && ms < 16 * 3600000) reloj = duracion(ms)
  } else if (ultimo?.type === 'ingreso_colacion') {
    clase = 'estado-turno en-colacion'
    texto = (
      <>
        En colación desde las <b>{hora(ultimo.recorded_at)}</b>
      </>
    )
  } else if (ultimo?.type === 'salida_colacion') {
    clase = 'estado-turno en-turno'
    texto = (
      <>
        En turno · volviste de colación a las <b>{hora(ultimo.recorded_at)}</b>
      </>
    )
  } else if (ultimo?.type === 'salida' && esHoy(ultimo.recorded_at)) {
    texto = (
      <>
        Turno terminado · saliste a las <b>{hora(ultimo.recorded_at)}</b>
      </>
    )
  }

  return (
    <div className={clase}>
      <span className="estado-turno-punto" />
      <span className="estado-turno-texto">{texto}</span>
      {reloj && <span className="estado-turno-reloj">{reloj}</span>}
    </div>
  )
}
