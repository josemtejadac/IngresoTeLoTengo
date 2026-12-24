/**
 * Repara la copia de la app guardada en el telefono cuando un archivo quedo danado.
 *
 * Justo despues de publicar, Cloudflare a veces entrega por unos minutos la pagina (HTML) en lugar de un archivo
 * nuevo de la app, y el telefono guarda esa copia mala (hasta 4 horas). Entonces una pantalla no abre:
 * "Failed to fetch dynamically imported module" y "Volver a cargar" no lo arreglaba. Pasaba sobre todo en los
 * telefonos del personal, que buscan version nueva cada 2 minutos y la bajan justo en esos minutos.
 *
 * Aqui se buscan esas copias malas y se cambian por el archivo bueno (saltando la copia del telefono y, si hace
 * falta, la de Cloudflare). Solo lee la lista de archivos guardados: si todo esta bien, no baja nada.
 * No toca la sesion, el carrito ni ningun dato guardado.
 */

function esArchivoBueno(resp: Response | undefined | null): resp is Response {
  return !!resp && resp.ok && !(resp.headers.get('content-type') || '').includes('text/html')
}

/** Baja el archivo bueno: primero sin la copia del telefono, despues tambien sin la de Cloudflare. */
async function bajarBueno(url: string): Promise<Response | null> {
  const intentos: [string, RequestCache][] = [
    [url, 'reload'],
    [`${url}?v=${Date.now()}`, 'no-store'],
  ]
  for (const [direccion, modo] of intentos) {
    try {
      const resp = await fetch(direccion, { cache: modo, credentials: 'same-origin' })
      if (!esArchivoBueno(resp)) continue
      // El de la otra direccion se guarda como si fuera el archivo original.
      return direccion === url ? resp : new Response(await resp.blob(), { status: 200, headers: resp.headers })
    } catch {
      // sin señal: se prueba lo siguiente
    }
  }
  return null
}

function esArchivoDeLaApp(u: URL): boolean {
  return u.origin === window.location.origin && u.pathname.startsWith('/assets/') && /\.(js|css)$/.test(u.pathname)
}

/** Direcciones de archivos de la app que aparecen en un mensaje de error (ej. el de "dynamically imported module"). */
export function archivosDelError(mensaje: string | undefined): string[] {
  if (!mensaje) return []
  return (mensaje.match(/https?:\/\/[^\s'"]+\.(?:js|css)/g) ?? []).filter((d) => {
    try {
      return esArchivoDeLaApp(new URL(d))
    } catch {
      return false
    }
  })
}

let enCurso: Promise<number> | null = null

/**
 * Revisa la copia guardada y cambia los archivos danados por los buenos. Devuelve cuantos reparo.
 * `extra`: archivos que fallaron (aunque no esten en la copia guardada, se refresca la copia del navegador).
 */
export function repararArchivosDanados(extra: string[] = []): Promise<number> {
  if (enCurso) return enCurso
  enCurso = (async () => {
    let reparados = 0
    const revisados = new Set<string>()
    try {
      if ('caches' in window) {
        for (const nombre of await caches.keys()) {
          const cache = await caches.open(nombre)
          for (const req of await cache.keys()) {
            const u = new URL(req.url)
            if (!esArchivoDeLaApp(u)) continue
            if (esArchivoBueno(await cache.match(req))) continue
            const direccion = u.origin + u.pathname
            revisados.add(direccion)
            const bueno = await bajarBueno(direccion)
            if (bueno) {
              await cache.put(req, bueno)
              reparados++
            } else {
              await cache.delete(req)
            }
          }
        }
      }
    } catch {
      // si no se puede revisar, se sigue igual
    }
    for (const direccion of extra) {
      if (revisados.has(direccion)) continue
      if (await bajarBueno(direccion)) reparados++
    }
    return reparados
  })().finally(() => {
    enCurso = null
  })
  return enCurso
}

/** Igual que repararArchivosDanados, pero sin esperar mas de `ms` (para no dejar a nadie esperando sin señal). */
export function repararConTope(extra: string[] = [], ms = 6000): Promise<void> {
  return Promise.race([repararArchivosDanados(extra).then(() => undefined), new Promise<void>((r) => setTimeout(r, ms))])
}
