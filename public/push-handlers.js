// Se agrega al Service Worker generado (via workbox.importScripts) para que las notificaciones
// funcionen aunque la app este cerrada o el celular con la pantalla bloqueada.

self.addEventListener('push', (event) => {
  let datos = { titulo: 'Te Lo Tengo Market', texto: 'Tienes una novedad.' }
  try {
    if (event.data) datos = { ...datos, ...event.data.json() }
  } catch {
    // si el mensaje no viene en JSON, se usa el texto por defecto
  }
  event.waitUntil(
    self.registration.showNotification(datos.titulo, {
      body: datos.texto,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: 'ingreso-pedido-' + Date.now(),
      renotify: true,
      // Sin esto, algunos navegadores muestran la notificacion muda: se fuerza sonido y vibracion.
      silent: false,
      vibrate: datos.urgente ? [300, 150, 300, 150, 300] : [200, 100, 200],
      // Los avisos de pedidos para el personal se quedan en pantalla hasta que los toquen.
      requireInteraction: !!datos.urgente,
      data: { pedidoId: datos.pedidoId, url: datos.url || '/' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = event.notification.data?.url || '/'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if ('focus' in client && client.url.includes(url)) return client.focus()
      }
      if (self.clients.openWindow) return self.clients.openWindow(url)
    }),
  )
})

// Una version nueva de la app se activa apenas se instala (antes esperaba que la propia app se lo pidiera; si la app
// habia quedado en blanco no podia pedirlo y el telefono seguia con la copia vieja).
self.addEventListener('install', () => {
  self.skipWaiting()
})

// Si el telefono guardo una copia danada de un archivo de la app (ej. se descargo justo mientras se publicaba una
// version nueva y llego una pagina en vez del archivo), se ignora esa copia y se baja el archivo bueno de internet.
// Este manejador va antes que el de workbox, asi que tiene prioridad para los archivos de /assets/.
//
// Justo despues de publicar, Cloudflare a veces entrega por unos minutos la pagina (HTML) en lugar de un archivo
// nuevo, y el telefono la guarda hasta 4 horas: la app quedaba con "Failed to fetch dynamically imported module"
// y "Volver a cargar" no servia (pasaba sobre todo en los telefonos del personal, que buscan version nueva seguido).
// Ahora, si llega una pagina en vez del archivo, se pide de nuevo saltando la copia del telefono y, si hace falta,
// tambien la de Cloudflare; el archivo bueno se guarda en lugar del malo (la app queda reparada sola).
// Lo normal (archivo bueno ya guardado) sigue igual de rapido: se entrega de inmediato, sin ir a internet.
function esArchivoBueno(resp) {
  return !!resp && resp.ok && !(resp.headers.get('content-type') || '').includes('text/html')
}

async function buscarGuardado(req) {
  for (const nombre of await caches.keys()) {
    const cache = await caches.open(nombre)
    const claves = await cache.keys(req, { ignoreSearch: true })
    if (claves.length) {
      const resp = await cache.match(claves[0])
      if (resp) return { cache, clave: claves[0], resp }
    }
  }
  return null
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/assets/')) return
  if (!/\.(js|css)$/.test(url.pathname)) return
  event.respondWith(
    (async () => {
      // Lo normal: el archivo bueno ya esta guardado y se entrega al tiro (igual que siempre).
      try {
        const rapido = await caches.match(req, { ignoreSearch: true })
        if (esArchivoBueno(rapido)) return rapido
      } catch {
        // sin acceso a la copia guardada: se baja de internet
      }
      let guardado = null
      try {
        guardado = await buscarGuardado(req)
      } catch {
        // idem
      }
      if (guardado && esArchivoBueno(guardado.resp)) return guardado.resp

      const reemplazarCopia = (resp) => {
        if (guardado) event.waitUntil(guardado.cache.put(guardado.clave, resp).catch(() => {}))
      }
      const intentos = [
        () => fetch(req),
        // saltando la copia del telefono
        () => fetch(url.href, { cache: 'reload', credentials: 'same-origin' }),
        // saltando tambien la copia de Cloudflare (otra direccion, el mismo archivo)
        () => fetch(url.origin + url.pathname + '?v=' + Date.now(), { cache: 'no-store', credentials: 'same-origin' }),
      ]
      let ultima = null
      for (let i = 0; i < intentos.length; i++) {
        try {
          const resp = await intentos[i]()
          ultima = resp
          if (!esArchivoBueno(resp)) continue
          // El de la otra direccion se entrega como si fuera el archivo pedido.
          const bueno = i === 2 ? new Response(await resp.blob(), { status: 200, headers: resp.headers }) : resp
          reemplazarCopia(bueno.clone())
          return bueno
        } catch {
          // sin señal: se prueba lo siguiente
        }
      }
      if (ultima) return ultima
      if (guardado) return guardado.resp
      return Response.error()
    })(),
  )
})
