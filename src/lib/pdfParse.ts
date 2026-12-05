export interface ParsedQuestion {
  num:     number
  text:    string
  options: string[]
}

const SKIP_PATTERNS = [
  /^Práctica de Matemáticas/,
  /^Matemáticas (Sétimo|Octavo|Noveno|Bachillerato)/,
  /^Matemática Bachillerato/,
  /^SELECCIÓN ÚNICA/,
  /^\d+ ÍTEMS$/,
  /^ÍTEMS$/,
  /^MINISTERIO/,
  /^DIRECCIÓN/,
  /^DEPARTAMENTO/,
  /^Recomendaciones/,
  /^Tercer Ciclo/,
  /^General Básica/,
  /^Convenio MEP/,
  /^Convocatoria/,
  /^BxM$/,
  /^_{5,}/,
  /^\d+$/,
]

// Casillas que algunos PDFs ponen antes de cada opción: "☐ a) 16".
const BOX = '☐□○◯▢❑■●◻⬜❒'
const BOX_RE = new RegExp(`[${BOX}]`, 'g')

// Marca de opción: letra a–e (mayúscula o minúscula) + ")" o ".", al inicio
// o después de un espacio/casilla. "(8 - 3)" no cuenta: antes del ")" hay un número.
const OPT_MARK = new RegExp(`(^|[\\s${BOX}])([a-eA-E])[).]\\s+`, 'g')

// Separa una línea en [texto previo, "A) …", "B) …", …] cuando trae opciones
// en la misma línea ("5 + 3 × 2 = ☐ a) 16 ☐ b) 13 ☐ c) 11"). Exige que las
// letras vayan en orden desde la a, para no confundir texto normal con opciones.
function splitOptions(line: string): string[] {
  const marks = [...line.matchAll(OPT_MARK)].map(m => ({
    letter: m[2].toUpperCase(),
    start:  m.index! + m[1].length,           // donde empieza la letra
    end:    m.index! + m[0].length,           // donde empieza el texto de la opción
  }))

  // Una sola marca al inicio de la línea: "☐ b) 13" o "a) texto".
  const startsWithMark = marks.length > 0 && line.slice(0, marks[0].start).replace(BOX_RE, '').trim() === ''
  if (marks.length === 1 && startsWithMark) {
    return [`${marks[0].letter}) ${line.slice(marks[0].end).replace(BOX_RE, '').trim()}`]
  }

  // Varias marcas en la línea: solo si son a, b, c… consecutivas.
  const seq = marks.findIndex(m => m.letter === 'A')
  if (seq === -1) return [line]
  const run = [marks[seq]]
  for (let k = seq + 1; k < marks.length; k++) {
    if (marks[k].letter.charCodeAt(0) === run[run.length - 1].letter.charCodeAt(0) + 1) run.push(marks[k])
  }
  if (run.length < 2) return [line]

  const out: string[] = []
  const before = line.slice(0, run[0].start).replace(BOX_RE, '').trim()
  if (before) out.push(before)
  run.forEach((m, k) => {
    const text = line.slice(m.end, k + 1 < run.length ? run[k + 1].start : undefined).replace(BOX_RE, '').trim()
    out.push(`${m.letter}) ${text}`)
  })
  return out
}

export function parseQuestionsFromText(rawText: string): ParsedQuestion[] {
  // Normalize lines: collapse runs of spaces, and fix "1 )" / "A )" produced
  // when pdfjs returns the number/letter and the bracket as separate items
  // that get joined with a space.
  const allLines = rawText
    .split('\n')
    .map(l => l.trim().replace(/^(\d+)\s+([.)]) */,  '$1$2 ')   // "1 ) texto" → "1) texto"
                       .replace(/^([A-D])\s+([.)]) */,  '$1$2 ')  // "A ) texto" → "A) texto"
                       .replace(/^(\d+)\.$/, '$1)'))              // "6." solo en la línea → "6)"
    .flatMap(l => {
      // "1) 5 + 3 × 2 = ☐ a) 16 ☐ b) 13" → "1) 5 + 3 × 2 =", "A) 16", "B) 13"
      const q = /^(\d+(?:\)\s*|\.\s+))(.*)$/.exec(l)
      if (!q) return splitOptions(l)
      const parts = splitOptions(q[2])
      return /^[A-E]\) /.test(parts[0]) && parts.length > 1
        ? [q[1].trim().replace(/\.$/, ')'), ...parts]   // la línea era solo número + opciones
        : [q[1] + parts[0], ...parts.slice(1)]
    })
    .map(l => l.replace(BOX_RE, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const lines = allLines.filter(l => !SKIP_PATTERNS.some(p => p.test(l)))

  const questions: ParsedQuestion[] = []
  let current: ParsedQuestion | null = null
  let inOptions = false

  // Returns true if a line looks like the start of a new question
  const isQuestionLine = (l: string) => {
    const qParen = /^(\d+)\)\s*(.*)/.exec(l)
    const qDot   = /^(\d+)\.\s+(.+)/.exec(l)
    if (qParen && !/^[A-D]\)/.test(l)) return true
    if (qDot   && !/^[A-D]\./.test(l) && parseInt(qDot[1]) <= 100) return true
    return false
  }

  // Returns true if a line looks like an option label (A) B) C) D) or A. B. C. D.)
  const isOptionLine = (l: string) => /^[A-E][.)]\s*/.test(l)

  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    // Detect question header
    const qParen = /^(\d+)\)\s*(.*)/.exec(line)
    const qDot   = /^(\d+)\.\s+(.+)/.exec(line)
    const isQParen = qParen && !/^[A-D]\)/.test(line)
    const isQDot   = qDot   && !/^[A-D]\./.test(line) && parseInt(qDot[1]) <= 100
    const qMatch   = isQParen ? qParen : isQDot ? qDot : null

    if (qMatch) {
      if (current && (current.options.length === 0 || current.options.length >= 2)) questions.push(current)
      current   = { num: parseInt(qMatch[1]), text: qMatch[2].trim(), options: [] }
      inOptions = false
      i++
      continue
    }

    if (!current) { i++; continue }

    // Detect option label
    const optMatch = /^([A-E])[.)]\s*(.*)/.exec(line)
    if (optMatch) {
      inOptions = true
      const val: string[] = optMatch[2] ? [optMatch[2]] : []
      let j = i + 1
      // Stop at next option label OR next question header
      while (j < lines.length && !isOptionLine(lines[j]) && !isQuestionLine(lines[j])) {
        val.push(lines[j])
        j++
      }
      current.options.push(val.join(' ').trim())
      i = j
      continue
    }

    if (!inOptions) {
      current.text += (current.text ? ' ' : '') + line
    }
    i++
  }

  if (current && (current.options.length === 0 || current.options.length >= 2)) questions.push(current)
  return questions
}
