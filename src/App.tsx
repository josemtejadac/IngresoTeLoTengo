import { lazy, Suspense, useState } from 'react'
import { useAuth } from './lib/useAuth'
import { supabaseConfigError } from './lib/supabase'
import { Home } from './routes/Home'
import { Login } from './routes/Login'
import { MarcaAgua } from './components/MarcaAgua'
import './App.css'
import '@fontsource-variable/plus-jakarta-sans/wght.css'
import './temaPersonal.css'
import './temaNavidad.css' // Navidad 2026 (se apaga solo el 1 de enero). BORRAR despues del 1 de enero.

// Cada ruta se baja aparte: asi un trabajador que solo marca entrada no descarga el panel de
// admin (con jsPDF, xlsx, html2canvas) ni la tienda, y el cliente de la tienda no descarga los
// paneles. Esto es lo que mas pesaba el arranque de la app en celulares con señal mala.
const Tienda = lazy(() => import('./routes/Tienda').then((m) => ({ default: m.Tienda })))
const AdminDashboard = lazy(() => import('./routes/admin/AdminDashboard').then((m) => ({ default: m.AdminDashboard })))
const WorkerDashboard = lazy(() => import('./routes/worker/WorkerDashboard').then((m) => ({ default: m.WorkerDashboard })))
// PAGINA WEB OCULTA (todavia no se usa): no se importa, asi no se descarga nada de ella (ni la guarda la app en el
// telefono). No se borro: sigue en src/routes/PaginaWeb.tsx. Para volver a mostrarla, quitar los comentarios
// marcados "PAGINA WEB OCULTA" aqui, en Home.tsx y en main.tsx.
// const PaginaWeb = lazy(() => import('./routes/PaginaWeb').then((m) => ({ default: m.PaginaWeb })))

function App() {
  const isTienda = window.location.pathname.startsWith('/tienda')
  // const isWeb = window.location.pathname.startsWith('/web') // PAGINA WEB OCULTA
  const [showLogin, setShowLogin] = useState(false)

  const { session, profile, loading } = useAuth()

  const contenido = (() => {
    if (supabaseConfigError) {
      return (
        <div className="page-center">
          <p className="error-text">{supabaseConfigError}</p>
        </div>
      )
    }

    // La tienda es publica: no requiere iniciar sesion.
    if (isTienda) {
      return <Tienda />
    }

    // La pagina web tambien es publica (vitrina del catalogo; para pagar lleva a la tienda).
    // PAGINA WEB OCULTA: mientras tanto, quien entra a /web ve la portada (ver main.tsx).
    // if (isWeb) {
    //   return <PaginaWeb />
    // }

    if (loading) {
      return (
        <div className="page-center">
          <p>Cargando...</p>
        </div>
      )
    }

    if (!session) {
      return showLogin ? (
        <Login onBack={() => setShowLogin(false)} />
      ) : (
        <Home onIngreso={() => setShowLogin(true)} />
      )
    }

    if (!profile) {
      return (
        <div className="page-center">
          <p>Tu cuenta no tiene un perfil asignado. Contacta al administrador.</p>
        </div>
      )
    }

    if (profile.role === 'admin') {
      return <AdminDashboard profile={profile} />
    }

    return <WorkerDashboard profile={profile} />
  })()

  return (
    <>
      <Suspense fallback={<div className="page-center"><p>Cargando...</p></div>}>{contenido}</Suspense>
      <MarcaAgua />
    </>
  )
}

export default App
