import { REMEMBER_ME_KEY, supabase } from './supabase'

/**
 * Con que pantalla abre la app instalada (el icono en el telefono).
 *
 * La app instalada siempre arranca en la portada ("/"). Para los clientes eso era un paso de mas: ahora, si el
 * telefono nunca se uso para entrar como trabajador o admin, la app instalada abre directo en la tienda.
 * Los telefonos del personal siguen igual que siempre (su panel, o la portada si cerraron sesion).
 * Desde el navegador (sin instalar) todo sigue igual: telotengomarket.cl muestra la portada.
 */

/** Direccion que lleva a la portada aunque el telefono sea de un cliente (enlace "Trabajadores" de la tienda). */
export const ENLACE_PORTADA_PERSONAL = '/?personal'

/** La app esta abierta desde el icono instalado, no desde el navegador. */
export function esAppInstalada(): boolean {
  try {
    return (
      window.matchMedia?.('(display-mode: standalone)').matches === true ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true
    )
  } catch {
    return false
  }
}

/**
 * En este telefono alguna vez se entro (o se intento entrar) como trabajador o admin: al iniciar sesion se guarda
 * "Mantener sesion iniciada" y eso queda aunque despues se cierre la sesion. Tambien cuenta una sesion abierta.
 */
function esTelefonoDelPersonal(): boolean {
  try {
    if (localStorage.getItem(REMEMBER_ME_KEY) !== null) return true
    for (const almacen of [localStorage, sessionStorage]) {
      for (let i = 0; i < almacen.length; i++) {
        const k = almacen.key(i)
        if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) return true
      }
    }
    return false
  } catch {
    // Si no se puede leer el telefono, se deja como siempre (portada).
    return true
  }
}

/* ---------- Contador anonimo de telefonos con la app instalada (ver supabase/contador_app_instalada.sql) ---------- */

const DISPOSITIVO_KEY = 'tlt-dispositivo'
const ULTIMA_APERTURA_KEY = 'tlt-apertura-dia'

/** Numero al azar de este telefono (no tiene nombre, telefono ni ningun dato de la persona). */
function idDelTelefono(): string {
  let id = localStorage.getItem(DISPOSITIVO_KEY)
  if (id && /^[0-9a-f-]{36}$/.test(id)) return id
  if (typeof crypto.randomUUID === 'function') {
    id = crypto.randomUUID()
  } else {
    const b = crypto.getRandomValues(new Uint8Array(16))
    b[6] = (b[6] & 0x0f) | 0x40
    b[8] = (b[8] & 0x3f) | 0x80
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
    id = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
  }
  localStorage.setItem(DISPOSITIVO_KEY, id)
  return id
}

function sistemaDelTelefono(): 'iphone' | 'android' | 'otro' {
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iphone'
  if (/Android/.test(ua)) return 'android'
  return 'otro'
}

function hoyEnChile(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date())
}

/**
 * Si la app se abrio desde el icono instalado, lo anota una vez al dia (un aviso chiquito, en segundo plano).
 * Si falla (sin señal, por ejemplo), no pasa nada y se intenta la proxima vez que se abra.
 */
export async function contarAperturaApp() {
  try {
    if (!esAppInstalada()) return
    const hoy = hoyEnChile()
    if (localStorage.getItem(ULTIMA_APERTURA_KEY) === hoy) return
    const { error } = await supabase.rpc('ingreso_registrar_apertura_app', {
      p_dispositivo: idDelTelefono(),
      p_tipo: esTelefonoDelPersonal() ? 'personal' : 'cliente',
      p_sistema: sistemaDelTelefono(),
    })
    if (!error) localStorage.setItem(ULTIMA_APERTURA_KEY, hoy)
  } catch {
    // no importa: es solo para contar
  }
}

/** Se llama al arrancar, antes de mostrar nada. Solo puede cambiar la portada ("/") por la tienda. */
export function elegirPantallaDeInicio() {
  const { pathname, search, hash } = window.location
  if (pathname !== '/') return
  const params = new URLSearchParams(search)
  if (params.has('personal')) {
    // Vino del enlace "Trabajadores" de la tienda: se muestra la portada y se limpia la direccion.
    params.delete('personal')
    const resto = params.toString()
    window.history.replaceState(null, '', '/' + (resto ? '?' + resto : '') + hash)
    return
  }
  if (esAppInstalada() && !esTelefonoDelPersonal()) {
    window.history.replaceState(null, '', '/tienda' + search + hash)
  }
}
