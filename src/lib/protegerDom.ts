// Protege la app cuando algo ajeno a ella cambia la pagina: el traductor del navegador (Chrome, Safari), extensiones
// o los navegadores que vienen dentro de otras apps. El traductor cambia cada texto por <font>texto</font>; despues,
// cuando React quiere quitar o mover ese texto (por ejemplo el boton "Confirmar pedido" que pasa a "Enviando..."),
// ya no lo encuentra donde lo dejo y el navegador lanza un error ("The object can not be found here" en iPhone).
// Eso mostraba "Ocurrio un error" justo al confirmar, aunque el pedido SI se habia enviado, y el cliente lo repetia.
// Aqui, en vez de fallar, se hace lo que React queria hacer. Cuando nada ajeno toco la pagina, todo funciona igual
// que siempre (solo cambia el caso que antes terminaba en error).
export function protegerDom() {
  if (typeof Node !== 'function' || !Node.prototype) return
  const proto = Node.prototype as Node & { __tltProtegido?: boolean }
  if (proto.__tltProtegido) return
  proto.__tltProtegido = true

  const quitarOriginal = proto.removeChild
  proto.removeChild = function removeChild<T extends Node>(this: Node, hijo: T): T {
    if (hijo.parentNode !== this) {
      // Ya no esta aqui: si quedo dentro de otro elemento (el del traductor), se saca de ahi.
      if (hijo.parentNode) quitarOriginal.call(hijo.parentNode, hijo)
      return hijo
    }
    return quitarOriginal.call(this, hijo) as T
  }

  const insertarOriginal = proto.insertBefore
  proto.insertBefore = function insertBefore<T extends Node>(this: Node, nuevo: T, referencia: Node | null): T {
    if (referencia && referencia.parentNode !== this) {
      // La referencia se movio: se pone al lado de ella donde este ahora, o al final si ya no esta en la pagina.
      if (referencia.parentNode) return insertarOriginal.call(referencia.parentNode, nuevo, referencia) as T
      return this.appendChild(nuevo)
    }
    return insertarOriginal.call(this, nuevo, referencia) as T
  }
}

/** La app esta en español: se declara asi y se pide no traducirla (el traductor era el que rompia la pantalla). */
export function marcarEspanolSinTraducir() {
  const html = document.documentElement
  html.lang = 'es'
  html.setAttribute('translate', 'no')
  html.classList.add('notranslate')
  if (!document.querySelector('meta[name="google"]')) {
    const meta = document.createElement('meta')
    meta.name = 'google'
    meta.content = 'notranslate'
    document.head.appendChild(meta)
  }
}
