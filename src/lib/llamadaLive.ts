// Una sesion de voz en tiempo real con Gemini Live (WebSocket), para un agente de la llamada.
// La clave de Google nunca llega al navegador: se usa un permiso temporal de un solo uso que entrega el servidor.

const URL_LIVE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained'

export type EstadoSesion = 'conectando' | 'lista' | 'reconectando' | 'cerrada' | 'error'

interface LlamadaFuncion {
  id: string
  name: string
  args?: Record<string, unknown>
}

export interface OpcionesSesion {
  modelo: string
  voz: string
  instrucciones: string
  herramientas: unknown[]
  /** Pide al servidor un permiso temporal de un solo uso. */
  pedirToken: () => Promise<string>
  alAudio: (pcm24kBase64: string) => void
  alTextoUsuario: (texto: string) => void
  alTextoAgente: (texto: string) => void
  alTurnoCompleto: () => void
  alInterrumpido: () => void
  alHerramienta: (nombre: string, args: Record<string, unknown>) => Promise<unknown>
  alPasarPalabra: (agente: string, motivo: string) => void
  alEstado: (estado: EstadoSesion, detalle?: string) => void
}

export class SesionLive {
  private ws: WebSocket | null = null
  private handle: string | null = null
  private lista = false
  private cerradaPorUsuario = false
  private reintentos = 0
  private opciones: OpcionesSesion

  constructor(opciones: OpcionesSesion) {
    this.opciones = opciones
  }

  get conectada(): boolean {
    return this.lista && this.ws?.readyState === WebSocket.OPEN
  }

  /** Abre la sesion y espera a que Gemini confirme la configuracion. */
  async conectar(): Promise<void> {
    this.cerradaPorUsuario = false
    this.opciones.alEstado(this.handle ? 'reconectando' : 'conectando')
    const token = await this.opciones.pedirToken()
    await new Promise<void>((resolver, rechazar) => {
      const ws = new WebSocket(`${URL_LIVE}?access_token=${encodeURIComponent(token)}`)
      this.ws = ws
      this.lista = false
      let resuelta = false

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            setup: {
              model: `models/${this.opciones.modelo}`,
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: { prebuiltVoiceConfig: { voiceName: this.opciones.voz } },
                  languageCode: 'es-419',
                },
              },
              systemInstruction: { parts: [{ text: this.opciones.instrucciones }] },
              tools: [{ functionDeclarations: this.opciones.herramientas }],
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              sessionResumption: this.handle ? { handle: this.handle } : {},
              contextWindowCompression: { slidingWindow: {} },
            },
          }),
        )
      }

      ws.onmessage = async (ev) => {
        let msg: Record<string, unknown>
        try {
          const texto = typeof ev.data === 'string' ? ev.data : await (ev.data as Blob).text()
          msg = JSON.parse(texto)
        } catch {
          return
        }
        if (msg.setupComplete !== undefined) {
          this.lista = true
          this.reintentos = 0
          this.opciones.alEstado('lista')
          if (!resuelta) {
            resuelta = true
            resolver()
          }
          return
        }
        this.procesar(msg)
      }

      ws.onclose = (ev) => {
        const eraLista = this.lista
        this.lista = false
        if (!resuelta) {
          resuelta = true
          rechazar(new Error(ev.reason || `No se pudo abrir la conversación de voz (código ${ev.code})`))
          return
        }
        if (this.cerradaPorUsuario) {
          this.opciones.alEstado('cerrada')
          return
        }
        // Google corta las conexiones largas (unos 10 minutos): se reconecta sola y sigue la misma conversacion.
        if (eraLista && this.reintentos < 5) {
          this.reintentos++
          this.opciones.alEstado('reconectando')
          setTimeout(() => {
            this.conectar().catch((e) => this.opciones.alEstado('error', e instanceof Error ? e.message : String(e)))
          }, 400 * this.reintentos)
        } else {
          this.opciones.alEstado('error', ev.reason || 'Se cortó la conversación de voz')
        }
      }
    })
  }

  private procesar(msg: Record<string, unknown>) {
    const sc = msg.serverContent as
      | {
          modelTurn?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] }
          inputTranscription?: { text?: string }
          outputTranscription?: { text?: string }
          interrupted?: boolean
          turnComplete?: boolean
        }
      | undefined
    if (sc) {
      for (const p of sc.modelTurn?.parts ?? []) {
        if (p.inlineData?.data && (p.inlineData.mimeType ?? 'audio/pcm').startsWith('audio/')) this.opciones.alAudio(p.inlineData.data)
      }
      if (sc.inputTranscription?.text) this.opciones.alTextoUsuario(sc.inputTranscription.text)
      if (sc.outputTranscription?.text) this.opciones.alTextoAgente(sc.outputTranscription.text)
      if (sc.interrupted) this.opciones.alInterrumpido()
      if (sc.turnComplete) this.opciones.alTurnoCompleto()
    }
    const tc = msg.toolCall as { functionCalls?: LlamadaFuncion[] } | undefined
    if (tc?.functionCalls?.length) this.ejecutarHerramientas(tc.functionCalls)
    const ru = msg.sessionResumptionUpdate as { newHandle?: string; resumable?: boolean } | undefined
    if (ru?.resumable && ru.newHandle) this.handle = ru.newHandle
  }

  private async ejecutarHerramientas(llamadas: LlamadaFuncion[]) {
    const respuestas = await Promise.all(
      llamadas.map(async (fc) => {
        const args = fc.args ?? {}
        if (fc.name === 'pasar_palabra') {
          this.opciones.alPasarPalabra(String(args.agente ?? ''), String(args.motivo ?? ''))
          return { id: fc.id, name: fc.name, response: { resultado: 'ok, tu compañero responde ahora', scheduling: 'SILENT' } }
        }
        try {
          const resultado = await this.opciones.alHerramienta(fc.name, args)
          return { id: fc.id, name: fc.name, response: { resultado } }
        } catch (e) {
          return { id: fc.id, name: fc.name, response: { error: e instanceof Error ? e.message : String(e) } }
        }
      }),
    )
    this.enviar({ toolResponse: { functionResponses: respuestas } })
  }

  private enviar(obj: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN && this.lista) this.ws.send(JSON.stringify(obj))
  }

  /** Audio del microfono: PCM 16 bits, 16 kHz, en base64. */
  enviarAudio(pcm16kBase64: string) {
    this.enviar({ realtimeInput: { audio: { data: pcm16kBase64, mimeType: 'audio/pcm;rate=16000' } } })
  }

  /** Texto escrito (o un aviso interno, como pasar la palabra). */
  enviarTexto(texto: string) {
    this.enviar({ realtimeInput: { text: texto } })
  }

  cerrar() {
    this.cerradaPorUsuario = true
    this.lista = false
    try {
      this.ws?.close()
    } catch {
      // ya estaba cerrada
    }
    this.ws = null
  }
}
