// Microfono (PCM 16 kHz para Gemini Live) y parlante (PCM 24 kHz que devuelve Gemini).

const BLOQUE_16K = 1600 // 100 ms a 16 kHz

const CODIGO_CAPTURA = `class CapturaLlamada extends AudioWorkletProcessor {
  process(inputs) {
    const canal = inputs[0] && inputs[0][0]
    if (canal) this.port.postMessage(canal.slice(0))
    return true
  }
}
registerProcessor('captura-llamada', CapturaLlamada)`

function aBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** Toma el audio del microfono y lo entrega en bloques de 100 ms (PCM 16 bits, 16 kHz, base64) con su volumen. */
export class Microfono {
  private ctx: AudioContext | null = null
  private nodo: AudioWorkletNode | ScriptProcessorNode | null = null
  private fuente: MediaStreamAudioSourceNode | null = null
  private pendiente: number[] = []
  private paso = 3
  private alBloque: (base64: string, nivel: number) => void = () => {}

  private propio = false
  private silencio: GainNode | null = null

  /**
   * Usa el mismo AudioContext de la llamada (creado al tocar "Iniciar llamada"): en iPhone el audio solo se
   * habilita si se crea en ese toque, no despues de pedir permisos.
   */
  async iniciar(stream: MediaStream, alBloque: (base64: string, nivel: number) => void, ctxCompartido?: AudioContext): Promise<void> {
    this.alBloque = alBloque
    const ctx = ctxCompartido ?? new AudioContext()
    this.propio = !ctxCompartido
    this.ctx = ctx
    this.paso = ctx.sampleRate / 16000
    this.fuente = ctx.createMediaStreamSource(stream)
    // Salida en silencio: algunos navegadores (Safari) solo procesan los nodos conectados a los parlantes.
    const silencio = ctx.createGain()
    silencio.gain.value = 0
    silencio.connect(ctx.destination)
    this.silencio = silencio
    const recibir = (muestras: Float32Array) => this.recibir(muestras)
    try {
      const url = URL.createObjectURL(new Blob([CODIGO_CAPTURA], { type: 'application/javascript' }))
      await ctx.audioWorklet.addModule(url)
      URL.revokeObjectURL(url)
      const nodo = new AudioWorkletNode(ctx, 'captura-llamada')
      nodo.port.onmessage = (ev) => recibir(ev.data as Float32Array)
      this.fuente.connect(nodo)
      nodo.connect(silencio)
      this.nodo = nodo
    } catch {
      // Navegadores sin AudioWorklet: metodo antiguo.
      const nodo = ctx.createScriptProcessor(4096, 1, 1)
      nodo.onaudioprocess = (ev) => recibir(ev.inputBuffer.getChannelData(0).slice(0))
      this.fuente.connect(nodo)
      nodo.connect(silencio)
      this.nodo = nodo
    }
    if (ctx.state === 'suspended') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1500))])
  }

  private recibir(muestras: Float32Array) {
    for (let i = 0; i < muestras.length; i++) this.pendiente.push(muestras[i])
    const necesarias = Math.ceil(BLOQUE_16K * this.paso)
    while (this.pendiente.length >= necesarias) {
      const entrada = this.pendiente.splice(0, necesarias)
      const salida = new Int16Array(BLOQUE_16K)
      let suma = 0
      for (let i = 0; i < BLOQUE_16K; i++) {
        // Promedio de las muestras que caen en cada muestra de salida (baja a 16 kHz sin chirridos).
        const desde = Math.floor(i * this.paso)
        const hasta = Math.min(entrada.length, Math.floor((i + 1) * this.paso))
        let v = 0
        for (let j = desde; j < hasta; j++) v += entrada[j]
        v = hasta > desde ? v / (hasta - desde) : 0
        suma += v * v
        const s = Math.max(-1, Math.min(1, v))
        salida[i] = s < 0 ? s * 0x8000 : s * 0x7fff
      }
      this.alBloque(aBase64(new Uint8Array(salida.buffer)), Math.sqrt(suma / BLOQUE_16K))
    }
  }

  detener() {
    try {
      this.fuente?.disconnect()
      this.nodo?.disconnect()
      this.silencio?.disconnect()
    } catch {
      // ya desconectado
    }
    if (this.propio) this.ctx?.close().catch(() => {})
    this.ctx = null
    this.pendiente = []
  }
}

/**
 * Crea el audio de la llamada en el mismo toque del boton (obligatorio en iPhone) y lo "despierta" con un
 * sonido mudo cortisimo. Debe llamarse ANTES de cualquier await.
 */
export function crearAudioDeLlamada(): AudioContext {
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  const ctx = new Ctx()
  try {
    const buffer = ctx.createBuffer(1, 1, 22050)
    const fuente = ctx.createBufferSource()
    fuente.buffer = buffer
    fuente.connect(ctx.destination)
    fuente.start(0)
  } catch {
    // sin desbloqueo
  }
  ctx.resume().catch(() => {})
  return ctx
}

/** Reproduce el audio de un agente en orden, sin cortes, y permite cortarlo al instante si lo interrumpen. */
export class Parlante {
  private ctx: AudioContext
  private analizador: AnalyserNode
  private siguiente = 0
  private fuentes = new Set<AudioBufferSourceNode>()
  private datos: Uint8Array<ArrayBuffer>

  constructor(ctx: AudioContext) {
    this.ctx = ctx
    this.analizador = ctx.createAnalyser()
    this.analizador.fftSize = 512
    this.analizador.connect(ctx.destination)
    this.datos = new Uint8Array(new ArrayBuffer(this.analizador.fftSize))
  }

  reproducir(base64: string) {
    const bin = atob(base64)
    const muestras = Math.floor(bin.length / 2)
    if (muestras === 0) return
    const buffer = this.ctx.createBuffer(1, muestras, 24000)
    const canal = buffer.getChannelData(0)
    for (let i = 0; i < muestras; i++) {
      let v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8)
      if (v >= 0x8000) v -= 0x10000
      canal[i] = v / 0x8000
    }
    const fuente = this.ctx.createBufferSource()
    fuente.buffer = buffer
    fuente.connect(this.analizador)
    const inicio = Math.max(this.ctx.currentTime + 0.03, this.siguiente)
    fuente.start(inicio)
    this.siguiente = inicio + buffer.duration
    this.fuentes.add(fuente)
    fuente.onended = () => this.fuentes.delete(fuente)
  }

  /** Corta todo lo que estaba por sonar (cuando lo interrumpen o se pasa la palabra). */
  detener() {
    for (const f of this.fuentes) {
      try {
        f.stop()
      } catch {
        // ya termino
      }
    }
    this.fuentes.clear()
    this.siguiente = 0
  }

  get hablando(): boolean {
    return this.ctx.currentTime < this.siguiente - 0.02
  }

  /** Segundos que faltan para que termine de hablar. */
  get restante(): number {
    return Math.max(0, this.siguiente - this.ctx.currentTime)
  }

  /** Volumen actual (0 a 1) para animar el recuadro del agente. */
  nivel(): number {
    this.analizador.getByteTimeDomainData(this.datos)
    let suma = 0
    for (let i = 0; i < this.datos.length; i++) {
      const v = (this.datos[i] - 128) / 128
      suma += v * v
    }
    return Math.sqrt(suma / this.datos.length)
  }
}
