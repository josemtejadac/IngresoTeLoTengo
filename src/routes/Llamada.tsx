import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { supabase } from '../lib/supabase'
import type { Profile } from '../types'
import { AGENTES, HERRAMIENTAS, MODELO_LIVE, instruccionesAgente, type AgenteId, type ContextoNegocio } from '../lib/agentesLlamada'
import { SesionLive, type EstadoSesion } from '../lib/llamadaLive'
import { Microfono, Parlante, crearAudioDeLlamada } from '../lib/audioLlamada'
import './llamada.css'

type Fase = 'inicio' | 'conectando' | 'en_llamada' | 'terminada'
type Quien = 'tu' | AgenteId | 'sistema'

interface Linea {
  id: number
  quien: Quien
  texto: string
}

// Volumen desde el que se considera que tu hablas encima del agente (para interrumpirlo). Por debajo, es el eco del parlante.
const UMBRAL_INTERRUPCION = 0.07

const NOMBRE: Record<Quien, string> = {
  tu: 'Tú',
  sistema: 'Aviso',
  sofia: 'Sofía',
  mateo: 'Mateo',
  valentina: 'Valentina',
}

const TEXTO_ESTADO: Record<EstadoSesion, string> = {
  conectando: 'Conectando…',
  lista: '',
  reconectando: 'Reconectando…',
  cerrada: 'Desconectada',
  error: 'Sin conexión',
}

async function llamarServidor<T = Record<string, unknown>>(accion: string, args?: unknown): Promise<T> {
  const { data, error } = await supabase.functions.invoke('ingreso-llamada', { body: { accion, args } })
  if (error) {
    let mensaje = error.message
    try {
      const respuesta = (error as { context?: Response }).context
      const cuerpo = respuesta ? await respuesta.json() : null
      if (cuerpo?.error) mensaje = cuerpo.error
    } catch {
      // sin detalle
    }
    throw new Error(mensaje)
  }
  if (data?.error) throw new Error(data.error)
  return data as T
}

function reloj(seg: number): string {
  const m = Math.floor(seg / 60)
  const s = seg % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * Llamada de voz en tiempo real con 3 agentes de IA (Gemini Live) que consultan los datos de Te Lo Tengo.
 * Solo lectura: los agentes no pueden cambiar nada. Solo para administradores.
 */
export function Llamada({ profile }: { profile: Profile }) {
  const jefe = profile.full_name.trim().split(/\s+/)[0] || 'jefe'
  const [fase, setFase] = useState<Fase>('inicio')
  const [error, setError] = useState<string | null>(null)
  const [activo, setActivo] = useState<AgenteId>('sofia')
  const [estados, setEstados] = useState<Record<AgenteId, EstadoSesion>>({ sofia: 'cerrada', mateo: 'cerrada', valentina: 'cerrada' })
  const [lineas, setLineas] = useState<Linea[]>([])
  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  const [hayCamara, setHayCamara] = useState(true)
  const [segundos, setSegundos] = useState(0)
  const [pensando, setPensando] = useState<AgenteId | null>(null)

  const activoRef = useRef<AgenteId>('sofia')
  const micOnRef = useRef(true)
  const nivelMic = useRef(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const sesiones = useRef<Partial<Record<AgenteId, SesionLive>>>({})
  const parlantes = useRef<Partial<Record<AgenteId, Parlante>>>({})
  const ctxAudio = useRef<AudioContext | null>(null)
  const micRef = useRef<Microfono | null>(null)
  const lineasRef = useRef<Linea[]>([])
  const lineaId = useRef(0)
  const cerradas = useRef(new Set<number>())
  const recuadros = useRef<Partial<Record<Quien, HTMLElement | null>>>({})
  const subtitulos = useRef<HTMLDivElement>(null)
  const bloqueoPantalla = useRef<{ release: () => Promise<void> } | null>(null)
  const enLlamada = useRef(false)

  useEffect(() => {
    lineasRef.current = lineas
    subtitulos.current?.scrollTo({ top: subtitulos.current.scrollHeight })
  }, [lineas])

  // ---- subtitulos ----
  const agregar = useCallback((quien: Quien, fragmento: string, cerrar = false) => {
    setLineas((prev) => {
      const ult = prev[prev.length - 1]
      let nuevas: Linea[]
      if (ult && ult.quien === quien && !cerradas.current.has(ult.id)) {
        nuevas = [...prev.slice(0, -1), { ...ult, texto: ult.texto + fragmento }]
      } else {
        if (ult) cerradas.current.add(ult.id)
        nuevas = [...prev, { id: ++lineaId.current, quien, texto: fragmento.trimStart() }]
      }
      if (cerrar) cerradas.current.add(nuevas[nuevas.length - 1].id)
      return nuevas.slice(-60)
    })
  }, [])

  const cerrarLinea = useCallback((quien: Quien) => {
    const ult = lineasRef.current[lineasRef.current.length - 1]
    if (ult && ult.quien === quien) cerradas.current.add(ult.id)
  }, [])

  const historial = useCallback((): string => {
    return lineasRef.current
      .filter((l) => l.quien !== 'sistema')
      .slice(-8)
      .map((l) => `${l.quien === 'tu' ? jefe : NOMBRE[l.quien]}: ${l.texto.trim()}`)
      .join('\n')
  }, [jefe])

  // ---- pasar la palabra ----
  const darPalabra = useCallback((destino: AgenteId, mensaje: string) => {
    activoRef.current = destino
    setActivo(destino)
    sesiones.current[destino]?.enviarTexto(mensaje)
  }, [])

  const pasarPalabraDesde = useCallback(
    (origen: AgenteId, destino: string, motivo: string) => {
      if (origen !== activoRef.current) return
      const agente = AGENTES.find((a) => a.id === destino)
      if (!agente || agente.id === origen) return
      // Se espera a que termine su frase ("te lo paso") antes de que hable el otro.
      const espera = (parlantes.current[origen]?.restante ?? 0) * 1000 + 200
      setTimeout(() => {
        darPalabra(
          agente.id,
          `[Te pasaron la palabra] ${NOMBRE[origen]} te pasa esta pregunta de ${jefe}: "${motivo}".\nLo último de la llamada:\n${historial()}\nResponde ahora a ${jefe}.`,
        )
      }, espera)
    },
    [darPalabra, historial, jefe],
  )

  const elegir = useCallback(
    (destino: AgenteId) => {
      if (!enLlamada.current || destino === activoRef.current) return
      for (const a of AGENTES) parlantes.current[a.id]?.detener()
      darPalabra(
        destino,
        `[Te pasaron la palabra] ${jefe} te eligió para hablar contigo.\nLo último de la llamada:\n${historial()}\nDile solo algo muy corto, como "¿Sí, dime?", y espera su pregunta.`,
      )
    },
    [darPalabra, historial, jefe],
  )

  // ---- colgar ----
  const colgar = useCallback((terminar = true) => {
    enLlamada.current = false
    for (const a of AGENTES) {
      sesiones.current[a.id]?.cerrar()
      parlantes.current[a.id]?.detener()
    }
    sesiones.current = {}
    parlantes.current = {}
    micRef.current?.detener()
    micRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    ctxAudio.current?.close().catch(() => {})
    ctxAudio.current = null
    bloqueoPantalla.current?.release().catch(() => {})
    bloqueoPantalla.current = null
    if (terminar) setFase('terminada')
  }, [])

  useEffect(() => () => colgar(false), [colgar])

  // ---- iniciar ----
  async function iniciar() {
    // El audio se crea en este mismo toque, antes de cualquier espera: si no, el iPhone lo deja mudo y la llamada no parte.
    let ctx: AudioContext
    try {
      ctx = crearAudioDeLlamada()
    } catch {
      setError('Este navegador no permite audio. Abre telotengomarket.cl/llamada en Chrome o Safari.')
      return
    }
    ctxAudio.current = ctx
    if (!navigator.mediaDevices?.getUserMedia) {
      ctx.close().catch(() => {})
      ctxAudio.current = null
      setError('Este navegador no deja usar el micrófono. Abre telotengomarket.cl/llamada directo en Chrome o Safari (no desde WhatsApp u otra app).')
      return
    }
    setError(null)
    setFase('conectando')
    setLineas([])
    setSegundos(0)
    cerradas.current.clear()
    activoRef.current = 'sofia'
    setActivo('sofia')
    micOnRef.current = true
    setMicOn(true)
    try {
      const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio, video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } })
        setHayCamara(true)
        setCamOn(true)
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio })
        setHayCamara(false)
        setCamOn(false)
      }
      streamRef.current = stream

      if (ctx.state === 'suspended') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1500))])
      for (const a of AGENTES) parlantes.current[a.id] = new Parlante(ctx)

      const contexto = await llamarServidor<ContextoNegocio>('contexto')

      const crear = (id: AgenteId) => {
        const agente = AGENTES.find((a) => a.id === id)!
        return new SesionLive({
          modelo: MODELO_LIVE,
          voz: agente.voz,
          instrucciones: instruccionesAgente(agente, contexto, jefe),
          herramientas: HERRAMIENTAS,
          pedirToken: async () => (await llamarServidor<{ token: string }>('token')).token,
          alAudio: (b64) => {
            if (enLlamada.current) parlantes.current[id]?.reproducir(b64)
          },
          alTextoUsuario: (t) => {
            if (activoRef.current === id) agregar('tu', t)
          },
          alTextoAgente: (t) => agregar(id, t),
          alTurnoCompleto: () => cerrarLinea(id),
          alInterrumpido: () => parlantes.current[id]?.detener(),
          alHerramienta: async (nombre, args) => {
            setPensando(id)
            try {
              return await llamarServidor(nombre, args)
            } finally {
              setPensando((p) => (p === id ? null : p))
            }
          },
          alPasarPalabra: (destino, motivo) => pasarPalabraDesde(id, destino, motivo),
          alEstado: (estado, detalle) => {
            setEstados((prev) => ({ ...prev, [id]: estado }))
            if (estado === 'error' && enLlamada.current) agregar('sistema', `${agente.nombre}: ${detalle ?? 'se perdió la conexión'}`, true)
          },
        })
      }

      // Sofia primero (saluda); Mateo y Valentina se conectan en paralelo.
      const sofia = crear('sofia')
      sesiones.current.sofia = sofia
      await sofia.conectar()
      for (const id of ['mateo', 'valentina'] as AgenteId[]) {
        const s = crear(id)
        sesiones.current[id] = s
        s.conectar().catch((e) => agregar('sistema', `${NOMBRE[id]} no se pudo conectar: ${e instanceof Error ? e.message : e}`, true))
      }

      const mic = new Microfono()
      micRef.current = mic
      await mic.iniciar(stream, (b64, nivel) => {
        nivelMic.current = nivel
        if (!micOnRef.current) return
        // Mientras un agente habla, solo pasa tu voz si hablas fuerte (para interrumpirlo); el resto es eco del parlante.
        const algunoHabla = AGENTES.some((a) => parlantes.current[a.id]?.hablando)
        if (algunoHabla && nivel < UMBRAL_INTERRUPCION) return
        sesiones.current[activoRef.current]?.enviarAudio(b64)
      }, ctx)

      enLlamada.current = true
      setFase('en_llamada')
      try {
        const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock
        if (wl) bloqueoPantalla.current = await wl.request('screen')
      } catch {
        // sin bloqueo de pantalla
      }
      sofia.enviarTexto(
        `[Inicio de la llamada] Saluda a ${jefe} en una o dos frases cortas: preséntate y presenta muy brevemente a Mateo y a Valentina. Luego espera su pregunta.`,
      )
    } catch (e) {
      colgar(false)
      setFase('inicio')
      const msg = e instanceof Error ? e.message : String(e)
      setError(
        /Permission|NotAllowed|denied/i.test(msg)
          ? 'Necesito permiso para usar el micrófono. Acéptalo en el navegador e intenta de nuevo.'
          : `No se pudo iniciar la llamada: ${msg}`,
      )
    }
  }

  // Muestra tu camara en tu recuadro.
  useEffect(() => {
    if (fase === 'en_llamada' && videoRef.current && streamRef.current) videoRef.current.srcObject = streamRef.current
  }, [fase])

  // Reloj de la llamada.
  useEffect(() => {
    if (fase !== 'en_llamada') return
    const t = setInterval(() => setSegundos((s) => s + 1), 1000)
    return () => clearInterval(t)
  }, [fase])

  // Animacion de quien habla (sin re-renderizar la pagina).
  useEffect(() => {
    if (fase !== 'en_llamada') return
    let raf = 0
    const tick = () => {
      for (const a of AGENTES) {
        const el = recuadros.current[a.id]
        if (el) el.style.setProperty('--nivel', Math.min(1, (parlantes.current[a.id]?.nivel() ?? 0) * 4).toFixed(3))
      }
      const yo = recuadros.current.tu
      if (yo) yo.style.setProperty('--nivel', micOnRef.current ? Math.min(1, nivelMic.current * 6).toFixed(3) : '0')
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [fase])

  function alternarMic() {
    micOnRef.current = !micOnRef.current
    setMicOn(micOnRef.current)
  }

  function alternarCamara() {
    const pista = streamRef.current?.getVideoTracks()[0]
    if (!pista) return
    pista.enabled = !pista.enabled
    setCamOn(pista.enabled)
  }

  const agenteActivo = AGENTES.find((a) => a.id === activo)!

  return (
    <div className="llamada">
      <header className="ll-barra">
        <div className="ll-titulo">
          <strong>Llamada Te Lo Tengo</strong>
          {fase === 'en_llamada' ? (
            <span className="ll-vivo">
              <i /> En vivo · {reloj(segundos)}
            </span>
          ) : (
            <span className="ll-sub">Tu equipo de IA, en tiempo real</span>
          )}
        </div>
        <a className="ll-volver" href="/">
          Volver al panel
        </a>
      </header>

      {(fase === 'inicio' || fase === 'conectando' || fase === 'terminada') && (
        <section className="ll-portada">
          <h1>{fase === 'terminada' ? 'Llamada terminada' : `Hola, ${jefe}`}</h1>
          <p className="ll-lead">
            {fase === 'terminada'
              ? `Duró ${reloj(segundos)}. Cuando quieras, vuelve a llamar.`
              : 'Habla por voz con tres asistentes que conocen Te Lo Tengo por dentro. Pregunta lo que quieras: ventas, pedidos, stock, el equipo… Ellos revisan los datos en vivo y te responden al instante.'}
          </p>
          <div className="ll-presentacion">
            {AGENTES.map((a) => (
              <div key={a.id} className="ll-mini" style={{ '--color': a.color } as CSSProperties}>
                <span className="ll-mini-avatar">{a.nombre[0]}</span>
                <strong>{a.nombre}</strong>
                <small>{a.rol}</small>
              </div>
            ))}
          </div>
          <button type="button" className="ll-boton-llamar" disabled={fase === 'conectando'} onClick={iniciar}>
            {fase === 'conectando' ? 'Conectando…' : fase === 'terminada' ? '📞 Volver a llamar' : '📞 Iniciar llamada'}
          </button>
          {error && <p className="ll-error">{error}</p>}
          <ul className="ll-notas">
            <li>Solo consultan: no pueden cambiar precios, stock, pedidos ni sueldos.</li>
            <li>Con audífonos la conversación es más fluida y puedes interrumpirlos cuando quieras.</li>
            <li>Toca a un agente para hablar con él, o pídele a uno que te pase con otro.</li>
          </ul>
        </section>
      )}

      {fase === 'en_llamada' && (
        <>
          <section className="ll-grilla">
            <div
              className={`ll-recuadro ll-yo${micOn ? '' : ' muteado'}`}
              ref={(el) => {
                recuadros.current.tu = el
              }}
            >
              {hayCamara && camOn ? (
                <video ref={videoRef} autoPlay muted playsInline className="ll-video" />
              ) : (
                <span className="ll-avatar ll-avatar-yo">{jefe[0]}</span>
              )}
              <div className="ll-pie">
                <strong>{jefe} (tú)</strong>
                {!micOn && <span className="ll-chip gris">Micrófono apagado</span>}
              </div>
            </div>
            {AGENTES.map((a) => (
              <button
                key={a.id}
                type="button"
                className={`ll-recuadro ll-agente${activo === a.id ? ' activo' : ''}`}
                style={{ '--color': a.color } as CSSProperties}
                ref={(el) => {
                  recuadros.current[a.id] = el
                }}
                onClick={() => elegir(a.id)}
                aria-label={activo === a.id ? `${a.nombre} tiene la palabra` : `Hablar con ${a.nombre}`}
              >
                <span className="ll-avatar">
                  <span className="ll-onda" />
                  <span className="ll-letra">{a.nombre[0]}</span>
                </span>
                <div className="ll-pie">
                  <strong>{a.nombre}</strong>
                  <small>{a.rol}</small>
                </div>
                <div className="ll-chips">
                  {activo === a.id && <span className="ll-chip">Tiene la palabra</span>}
                  {activo !== a.id && estados[a.id] === 'lista' && <span className="ll-chip gris">Toca para hablarle</span>}
                  {pensando === a.id && <span className="ll-chip pensando">Revisando datos…</span>}
                  {TEXTO_ESTADO[estados[a.id]] && <span className="ll-chip gris">{TEXTO_ESTADO[estados[a.id]]}</span>}
                </div>
              </button>
            ))}
          </section>

          <section className="ll-subtitulos" ref={subtitulos} aria-live="polite">
            {lineas.length === 0 && <p className="ll-vacio">{agenteActivo.nombre} está por saludarte…</p>}
            {lineas.map((l) => (
              <p key={l.id} className={`ll-linea ll-${l.quien}`}>
                <strong>{NOMBRE[l.quien]}:</strong> {l.texto}
              </p>
            ))}
          </section>

          <nav className="ll-controles">
            <button type="button" className={micOn ? '' : 'apagado'} onClick={alternarMic} aria-label={micOn ? 'Silenciar micrófono' : 'Activar micrófono'}>
              {micOn ? '🎙️' : '🔇'}
              <span>{micOn ? 'Micrófono' : 'Silenciado'}</span>
            </button>
            {hayCamara && (
              <button type="button" className={camOn ? '' : 'apagado'} onClick={alternarCamara} aria-label={camOn ? 'Apagar cámara' : 'Encender cámara'}>
                {camOn ? '📷' : '🚫'}
                <span>Cámara</span>
              </button>
            )}
            <button type="button" className="ll-colgar" onClick={() => colgar()} aria-label="Colgar">
              📞
              <span>Colgar</span>
            </button>
          </nav>
        </>
      )}
    </div>
  )
}
