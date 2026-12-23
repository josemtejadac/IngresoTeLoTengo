import { OTRAS_TORRES } from '../lib/torres'

export const TODAS_LAS_TORRES = 'todas'

interface Props {
  /** Torres que hay en los pedidos (letras, y OTRAS_TORRES al final si hay). */
  torres: string[]
  value: string
  onChange: (v: string) => void
  cuentas: Record<string, number>
}

/** Filtro de pedidos por torre (se combina con el filtro de pago). */
export function FiltroTorreBotones({ torres, value, onChange, cuentas }: Props) {
  // Con una sola torre (o ninguna) el filtro no aporta nada.
  if (torres.length < 2) return null
  const opciones = [TODAS_LAS_TORRES, ...torres]
  return (
    <div className="filtro-pago filtro-torre" role="group" aria-label="Filtrar por torre">
      <span className="filtro-torre-etiqueta">🏢 Torre:</span>
      {opciones.map((t) => (
        <button
          key={t}
          type="button"
          className={value === t ? 'btn btn-primary btn-small' : 'btn btn-secondary btn-small'}
          aria-pressed={value === t}
          onClick={() => onChange(t)}
        >
          {t === TODAS_LAS_TORRES ? 'Todas' : t === OTRAS_TORRES ? 'Otras' : t} ({cuentas[t] ?? 0})
        </button>
      ))}
    </div>
  )
}
