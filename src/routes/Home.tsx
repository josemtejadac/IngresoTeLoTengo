import { Logo } from '../components/Logo'
import { Icono } from '../components/Icono'

interface HomeProps {
  onIngreso: () => void
}

export function Home({ onIngreso }: HomeProps) {
  return (
    <div className="page-center">
      <div className="card login-form portada">
        <div className="login-brand">
          <Logo size={80} />
          <h1>Te Lo Tengo Market</h1>
          <p className="portada-lema">Tu almacén dentro del condominio</p>
        </div>
        <p className="subtitle portada-pregunta">¿Qué quieres hacer?</p>
        <button className="btn btn-primary" onClick={onIngreso}>
          <Icono nombre="persona" />
          <span>Ingreso trabajadores</span>
        </button>
        <a className="btn btn-secondary" href="/tienda">
          <Icono nombre="tienda" />
          <span>Tienda</span>
        </a>
        {/* PAGINA WEB OCULTA (todavia no se usa). No se borro: para volver a mostrarla, quitar este comentario
            y ver tambien App.tsx y main.tsx (buscar "PAGINA WEB OCULTA").
        <a className="btn btn-web" href="/web">
          <Icono nombre="web" />
          <span>Página web</span>
        </a>
        */}
      </div>
    </div>
  )
}
