import { Component, type ReactNode } from 'react'
import { archivosDelError, repararConTope } from './lib/repararArchivos'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
  cargando: boolean
}

/** Error al bajar un archivo de la app (normalmente justo despues de publicar una version nueva). */
function esErrorDeCarga(error: Error): boolean {
  return /dynamically imported module|Failed to fetch|Importing a module script failed|error loading/i.test(error.message)
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, cargando: false }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error) {
    // Una pestaña con la version anterior abierta pide archivos que ya no existen, o el telefono guardo un archivo
    // danado: se reparan los archivos y se recarga sola (una vez por minuto como maximo), en vez de dejar el error.
    if (!esErrorDeCarga(error)) return
    try {
      const ultima = Number(sessionStorage.getItem('tlt-recarga-error') ?? 0)
      if (Date.now() - ultima < 60_000) return
      sessionStorage.setItem('tlt-recarga-error', String(Date.now()))
    } catch {
      // sin almacenamiento: se intenta recargar igual
    }
    this.volverACargar()
  }

  /** Repara los archivos danados (si hay) y recarga. */
  volverACargar = () => {
    if (this.state.cargando) return
    this.setState({ cargando: true })
    void repararConTope(archivosDelError(this.state.error?.message)).finally(() => window.location.reload())
  }

  render() {
    const { error, cargando } = this.state
    if (error) {
      const boton = (
        <button type="button" className="btn btn-primary" onClick={this.volverACargar} disabled={cargando}>
          {cargando ? 'Cargando...' : 'Volver a cargar'}
        </button>
      )
      // En la tienda: que el cliente no repita un pedido que probablemente ya llego.
      if (window.location.pathname.startsWith('/tienda')) {
        return (
          <div className="page-center">
            <div
              style={{ maxWidth: 420, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 12, overflowWrap: 'anywhere' }}
            >
              <p className="error-text">Ocurrió un error: {error.message}</p>
              <p>
                Si estabas enviando un pedido, <strong>no lo repitas</strong>: toca «Volver a cargar» y revísalo en «Mis
                pedidos».
              </p>
              {boton}
            </div>
          </div>
        )
      }
      // App del personal y portada: tarjeta en columna (antes el mensaje y el boton quedaban en una fila y se salian
      // de la pantalla).
      const deCarga = esErrorDeCarga(error)
      return (
        <div className="page-center">
          <div className="error-pantalla">
            <p className="error-pantalla-titulo">{deCarga ? 'Actualizando la app...' : 'Ocurrió un error'}</p>
            {deCarga ? (
              <p>Se está bajando la versión nueva. Si no se abre sola en unos segundos, toca «Volver a cargar».</p>
            ) : null}
            <p className={deCarga ? 'error-pantalla-detalle' : 'error-text'}>{error.message}</p>
            {boton}
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
