import { useCallback, useEffect, useState } from 'react'
import type { Profile } from '../types'
import { supabase } from '../lib/supabase'
import { formatCLP, valorDiaFalta } from '../lib/payroll'
import { fechaCorta, loadFaltasDesde, marcarFalta, quitarFalta, type Falta } from '../lib/faltas'

function hoyChile(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' })
}

function haceDias(n: number): string {
  const d = new Date(`${hoyChile()}T12:00:00`)
  d.setDate(d.getDate() - n)
  return d.toISOString().slice(0, 10)
}

/**
 * El admin marca las faltas (dia que el trabajador no vino). Cada falta descuenta el dia del sueldo
 * (mensual / 30, semanal / 7) y le quita el bono semanal de esa semana. El trabajador lo ve en "Mi sueldo".
 */
export function FaltasAdmin({ workers, onCambio }: { workers: Profile[]; onCambio?: () => void }) {
  const activos = workers.filter((w) => w.active && w.role === 'worker')
  const [workerId, setWorkerId] = useState('')
  const [fecha, setFecha] = useState(haceDias(1))
  const [faltas, setFaltas] = useState<Falta[] | null>(null)
  const [activado, setActivado] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)

  const cargar = useCallback(async () => {
    try {
      setFaltas(await loadFaltasDesde(haceDias(45)))
      setActivado(true)
    } catch {
      setFaltas([])
      setActivado(false)
    }
  }, [])

  useEffect(() => {
    cargar()
  }, [cargar])

  const nombre = (id: string) => workers.find((w) => w.id === id)?.full_name ?? 'Trabajador'
  const elegido = activos.find((w) => w.id === workerId)

  async function marcar() {
    setError(null)
    setAviso(null)
    if (!elegido) {
      setError('Elige al trabajador.')
      return
    }
    if (!fecha || fecha > hoyChile()) {
      setError('Elige hoy o un día anterior.')
      return
    }
    setBusy(true)
    try {
      // Si ese dia marco entrada, se avisa antes (puede ser un error).
      const desde = new Date(`${fecha}T00:00:00`)
      const hasta = new Date(`${fecha}T00:00:00`)
      hasta.setDate(hasta.getDate() + 1)
      const { count } = await supabase
        .from('ingreso_attendance')
        .select('id', { count: 'exact', head: true })
        .eq('worker_id', elegido.id)
        .eq('type', 'entrada')
        .gte('recorded_at', desde.toISOString())
        .lt('recorded_at', hasta.toISOString())
      const valor = valorDiaFalta(elegido)
      const pregunta =
        (count ?? 0) > 0
          ? `Ojo: ${elegido.full_name} SÍ marcó entrada el ${fechaCorta(fecha)}. ¿Marcar falta igual? Se descuenta ${formatCLP(valor)} y pierde el bono semanal de esa semana.`
          : `¿Marcar falta a ${elegido.full_name} el ${fechaCorta(fecha)}? Se descuenta ${formatCLP(valor)} y pierde el bono semanal de esa semana.`
      if (!window.confirm(pregunta)) return
      await marcarFalta(elegido.id, fecha)
      setAviso(`Falta marcada: ${elegido.full_name}, ${fechaCorta(fecha)} (-${formatCLP(valor)}). Ya lo ve en su sueldo.`)
      await cargar()
      onCambio?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo marcar la falta')
    } finally {
      setBusy(false)
    }
  }

  async function quitar(f: Falta) {
    if (!window.confirm(`¿Quitar la falta de ${nombre(f.worker_id)} del ${fechaCorta(f.fecha)}? Se devuelve el día y, si la semana cumplió la meta, el bono.`)) return
    setError(null)
    setAviso(null)
    try {
      await quitarFalta(f.id)
      setAviso('Falta quitada.')
      await cargar()
      onCambio?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo quitar la falta')
    }
  }

  return (
    <section className="card">
      <h2>Faltas</h2>
      <p className="subtitle">
        Marca el día que un trabajador no vino. Se le descuenta ese día del sueldo (mensual ÷ 30, semanal ÷ 7) y pierde el
        bono semanal de esa semana. Él lo ve en &quot;Mi sueldo&quot;.
      </p>
      {!activado && (
        <p className="error-text">Falta activar esta función en la base de datos (correr el SQL faltas.sql).</p>
      )}
      {activado && (
        <div className="faltas-form">
          <select value={workerId} onChange={(e) => setWorkerId(e.target.value)} aria-label="Trabajador">
            <option value="">Elige al trabajador…</option>
            {activos.map((w) => (
              <option key={w.id} value={w.id}>
                {w.full_name}
              </option>
            ))}
          </select>
          <input type="date" value={fecha} max={hoyChile()} onChange={(e) => setFecha(e.target.value)} aria-label="Día de la falta" />
          <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={marcar}>
            {busy ? 'Guardando…' : 'Marcar falta'}
          </button>
        </div>
      )}
      {elegido && (
        <p className="subtitle">
          Descuento por día para {elegido.full_name}: <strong>{formatCLP(valorDiaFalta(elegido))}</strong> (
          {elegido.pay_frequency === 'weekly' ? `sueldo semanal ${formatCLP(elegido.pay_amount ?? 0)} ÷ 7` : `sueldo mensual ${formatCLP(elegido.pay_amount ?? 0)} ÷ 30`})
        </p>
      )}
      {error && <p className="error-text">{error}</p>}
      {aviso && <p className="horario-ok">{aviso}</p>}
      {faltas && faltas.length > 0 && (
        <ul className="horario-lista">
          {faltas.map((f) => {
            const w = workers.find((x) => x.id === f.worker_id)
            return (
              <li key={f.id}>
                <span>
                  <strong>{nombre(f.worker_id)}</strong> · {fechaCorta(f.fecha)}
                  {w && <> · -{formatCLP(valorDiaFalta(w))}</>}
                </span>
                <button type="button" className="btn-link btn-quitar" onClick={() => quitar(f)}>
                  Quitar
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
