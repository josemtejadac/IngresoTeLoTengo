/**
 * La torre la escribe el cliente a mano ("F", "f", "Torre f", "Fagnano", "G Galletué", "Dpto 303G"...).
 * Para filtrar los pedidos se agrupa cada una en su letra; lo que no se reconoce queda en "Otras".
 */
export const OTRAS_TORRES = 'otras'

// Las torres del condominio. Cada una tiene tambien un nombre (y asi la escriben algunos clientes).
const LETRAS = new Set(['E', 'F', 'G', 'H'])
const NOMBRES: Record<string, string> = {
  esmeralda: 'E',
  fagnano: 'F',
  galletue: 'G',
  huemul: 'H',
}

/** Letra de la torre (E, F, G o H) o OTRAS_TORRES si no se reconoce (ej. "Portería"). */
export function torreDe(texto: string | null | undefined): string {
  const t = (texto ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  for (const [nombre, letra] of Object.entries(NOMBRES)) {
    if (t.includes(nombre)) return letra
  }
  const tokens = t
    .replace(/\(.*?\)/g, ' ')
    .replace(/torre/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  // Una letra sola: "f", "Torre G", "TorreG", "Torre F Quincho".
  for (const tok of tokens) {
    const letra = tok.toUpperCase()
    if (tok.length === 1 && LETRAS.has(letra)) return letra
  }
  // Letra pegada al numero: "F1209", "303G".
  for (const tok of tokens) {
    const m = tok.match(/^([a-z])\d+$/) ?? tok.match(/^\d+([a-z])$/)
    if (m && LETRAS.has(m[1].toUpperCase())) return m[1].toUpperCase()
  }
  // "Portería", "Quincho", un numero solo, una letra que no es torre ("D", "T")...
  return OTRAS_TORRES
}

/** Las torres que aparecen en una lista de pedidos, en orden (E, F, G... y "Otras" al final). */
export function torresDe(torres: (string | null | undefined)[]): string[] {
  const set = new Set(torres.map(torreDe))
  return [...set].sort((a, b) => (a === OTRAS_TORRES ? 1 : b === OTRAS_TORRES ? -1 : a.localeCompare(b)))
}
