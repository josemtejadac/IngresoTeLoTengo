import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './ErrorBoundary.tsx'
import { registrarServiceWorker } from './registrarServiceWorker'
import { esTemaNavidad } from './lib/temaTienda'
import { marcarEspanolSinTraducir, protegerDom } from './lib/protegerDom'
import { contarAperturaApp, elegirPantallaDeInicio } from './lib/inicioApp'
import { archivosDelError, repararArchivosDanados, repararConTope } from './lib/repararArchivos'

// PAGINA WEB OCULTA (todavia no se usa): quien entra a /web (por un enlace viejo, por ejemplo) ve la portada, sin
// descargar nada de la web. No se borro: para volver a mostrarla, quitar este bloque y ver App.tsx y Home.tsx.
if (window.location.pathname.startsWith('/web')) {
  window.history.replaceState(null, '', '/')
}

// La app instalada en el telefono de un cliente abre directo en la tienda (ver lib/inicioApp.ts). Los telefonos del
// personal y el navegador siguen igual. Va antes de todo lo demas, que mira en que pantalla se esta.
try {
  elegirPantallaDeInicio()
} catch {
  // Si algo falla, se abre la portada como siempre.
}
// Contador anonimo de telefonos con la app instalada: una vez al dia, 8 s despues de abrir (no estorba la carga).
setTimeout(() => void contarAperturaApp(), 8000)

// Tienda y app del personal (NO la pagina web, que queda como siempre): se declara en español y sin traducir, y la
// app se protege si algo ajeno cambia la pagina. Antes, con el traductor del navegador activo, al confirmar un pedido
// salia "Ocurrio un error" aunque el pedido SI llegaba, y el cliente lo volvia a hacer.
if (!window.location.pathname.startsWith('/web')) {
  try {
    marcarEspanolSinTraducir()
    protegerDom()
  } catch {
    // Si algo falla aqui, la app sigue funcionando igual que antes.
  }
}

registrarServiceWorker()

// El diseño nuevo (verde, letra Plus Jakarta Sans, menu de abajo) es solo para la app del personal y la portada.
// La tienda (/tienda) y la pagina web (/web) quedan con su diseño de siempre.
{
  const ruta = window.location.pathname
  if (!ruta.startsWith('/tienda') && !ruta.startsWith('/web')) document.body.classList.add('app-interna')
}
// Tema de Navidad (solo el aspecto, ver temaNavidad.css): personal y tienda, nunca la pagina web.
// Se revisa cada minuto: el 1 de enero (hora de Chile) se quita solo, aunque la app quede abierta.
// BORRAR despues del 1 de enero junto con temaNavidad.css.
{
  const aplicarNavidad = () => {
    try {
      const activo = esTemaNavidad() && !window.location.pathname.startsWith('/web')
      document.body.classList.toggle('tema-navidad', activo)
    } catch {
      // Si algo falla, la app sigue normal sin el adorno.
    }
  }
  aplicarNavidad()
  setInterval(aplicarNavidad, 60_000)
  window.addEventListener('popstate', aplicarNavidad)
}
// Marca de version (cambia el nombre del archivo principal al publicar, util tras limpiar la cache de Cloudflare).
;(window as unknown as { __tltBuild: string }).__tltBuild = '2026-12-07'

// Si al abrir una pantalla falla la descarga de su archivo (por ejemplo justo mientras se publica una version
// nueva), se recarga la app una sola vez para tomar los archivos nuevos, en vez de quedar en blanco.
// Como maximo 3 veces por visita y con 1 minuto entre una y otra (antes era 1 sola vez por visita: si se publicaban
// varias versiones seguidas, el telefono quedaba en blanco).
// Antes de recargar se reparan los archivos que el telefono guardo danados (ver lib/repararArchivos.ts): si no,
// la recarga volvia a tomar la copia mala y la pantalla seguia con el error.
window.addEventListener('vite:preloadError', (evento) => {
  // OJO: no se llama preventDefault: si se hiciera, la pantalla recibiria un resultado vacio y fallaria.
  try {
    const datos = JSON.parse(sessionStorage.getItem('tlt-recarga-chunk-v2') ?? '{"n":0,"t":0}') as { n: number; t: number }
    if (datos.n >= 3 || Date.now() - datos.t < 60_000) return
    sessionStorage.setItem('tlt-recarga-chunk-v2', JSON.stringify({ n: datos.n + 1, t: Date.now() }))
  } catch {
    // sin sessionStorage igual se intenta recargar
  }
  const mensaje = (evento as Event & { payload?: { message?: string } }).payload?.message
  void repararConTope(archivosDelError(mensaje)).finally(() => window.location.reload())
})

// Revision silenciosa 15 s despues de abrir: si algun archivo guardado quedo danado, se repara antes de que se use.
// Si todo esta bien no baja nada (solo mira la lista de archivos guardados).
setTimeout(() => void repararArchivosDanados(), 15_000)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
