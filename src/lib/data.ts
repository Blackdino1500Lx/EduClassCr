import { supabase } from './supabase'
import JSZip from 'jszip'

export type Subject = 'Matemáticas' | 'Español' | 'Ciencias' | 'Estudios Sociales' | 'Inglés'
export type Grade   = '7° Grado' | '8° Grado' | '9° Grado' | '10° Grado' | '11° Grado' | 'Universitario' | 'Adulto'
export type Level   = 'Básico' | 'Intermedio' | 'Avanzado'

export interface Student {
  id: string; firstName: string; lastName: string
  grade: Grade; level: Level; pin: string; createdAt: string
}
export interface Question {
  id: string; text: string; type: 'open' | 'multiple'
  options?: string[]; correctOption?: number; points: number
  imageUrl?: string     // imagen adjunta (para gráficas de matemáticas)
  hasSandbox?: boolean  // sandbox de texto+dibujo para desarrollo de matemáticas
}

export interface Lesson {
  id: string; title: string; subject: Subject
  content?: string       // texto enriquecido
  fileUrl?: string       // URL del PDF en Storage
  fileName?: string
  examKey?: string       // key for matching images: normalize(folder_filename)
  youtubeUrl?: string    // link de YouTube
  pageImages?: string[]  // URLs de páginas extraídas como imágenes
  assignedTo: string[]
  isActive: boolean
  createdAt: string
}
export interface Practice {
  id: string; title: string; subject: Subject; description: string
  questions: Question[]; assignedTo: string[]; dueDate?: string
  createdAt: string; isActive: boolean
  lessonId?: string      // lección asociada opcional
}
export interface Answer {
  questionId: string
  value: string | number
  text?: string          // desarrollo escrito en preguntas de opción múltiple con sandbox
  canvasImage?: string   // imagen PNG base64 del sandbox (solo preguntas con hasSandbox)
}
export interface Submission {
  id: string; practiceId: string; studentId: string; answers: Answer[]
  submittedAt: string; score?: number; reviewed: boolean
  teacherNote?: string; antiCheatFlags: string[]
}

// ── Mappers ──────────────────────────────────────────────────────
const toStudent  = (r: any): Student  => ({ id: r.id, firstName: r.first_name, lastName: r.last_name, grade: r.grade, level: r.level, pin: r.pin, createdAt: r.created_at })
const toPractice = (r: any): Practice => ({ id: r.id, title: r.title, subject: r.subject, description: r.description ?? '', questions: r.questions ?? [], assignedTo: r.assigned_to ?? [], dueDate: r.due_date ?? undefined, createdAt: r.created_at, isActive: r.is_active, lessonId: r.lesson_id ?? undefined })
const toLesson   = (r: any): Lesson   => ({ id: r.id, title: r.title, subject: r.subject, content: r.content ?? undefined, fileUrl: r.file_url ?? undefined, fileName: r.file_name ?? undefined, examKey: r.exam_key ?? undefined, youtubeUrl: r.youtube_url ?? undefined, pageImages: r.page_images ?? undefined, assignedTo: r.assigned_to ?? [], isActive: r.is_active, createdAt: r.created_at })
const toSub      = (r: any): Submission => ({ id: r.id, practiceId: r.practice_id, studentId: r.student_id, answers: r.answers ?? [], submittedAt: r.submitted_at, score: r.score ?? undefined, reviewed: r.reviewed, teacherNote: r.teacher_note ?? undefined, antiCheatFlags: r.anti_cheat_flags ?? [] })

// ── DB ───────────────────────────────────────────────────────────
async function getUid(): Promise<string> {
  const { data } = await supabase.auth.getUser()
  if (!data.user) throw new Error('No hay sesión activa. Iniciá sesión primero.')
  return data.user.id
}

export const db = {
  students: {
    async getAll(): Promise<Student[]> {
      const { data, error } = await supabase.from('students').select('*').order('created_at')
      if (error) throw error; return (data ?? []).map(toStudent)
    },
    async add(s: Omit<Student, 'id'|'createdAt'>): Promise<Student> {
      const { data, error } = await supabase.from('students')
        .insert({ first_name: s.firstName, last_name: s.lastName, grade: s.grade, level: s.level, pin: s.pin })
        .select().single()
      if (error) throw error; return toStudent(data)
    },
    async delete(id: string) { const { error } = await supabase.from('students').delete().eq('id', id); if (error) throw error },
    async isPinTaken(pin: string, excludeId?: string): Promise<boolean> {
      let q = supabase.from('students').select('id').eq('pin', pin)
      if (excludeId) q = q.neq('id', excludeId)
      const { data } = await q; return (data?.length ?? 0) > 0
    },
  },

  lessons: {
    async getAll(): Promise<Lesson[]> {
      const { data, error } = await supabase.from('lessons').select('*').order('created_at', { ascending: false })
      if (error) throw error; return (data ?? []).map(toLesson)
    },
    async add(l: Omit<Lesson, 'id'|'createdAt'>): Promise<Lesson> {
      const { data, error } = await supabase.from('lessons')
        .insert({ title: l.title, subject: l.subject, content: l.content ?? null, file_url: l.fileUrl ?? null, file_name: l.fileName ?? null, exam_key: l.examKey ?? null, youtube_url: l.youtubeUrl ?? null, page_images: l.pageImages ?? null, assigned_to: l.assignedTo, is_active: l.isActive })
        .select().single()
      if (error) throw error; return toLesson(data)
    },
    async update(l: Lesson): Promise<void> {
      const { error } = await supabase.from('lessons')
        .update({ title: l.title, subject: l.subject, content: l.content ?? null, file_url: l.fileUrl ?? null, file_name: l.fileName ?? null, exam_key: l.examKey ?? null, youtube_url: l.youtubeUrl ?? null, page_images: l.pageImages ?? null, assigned_to: l.assignedTo, is_active: l.isActive })
        .eq('id', l.id)
      if (error) throw error
    },
    async delete(id: string) { const { error } = await supabase.from('lessons').delete().eq('id', id); if (error) throw error },
  },

  practices: {
    async getAll(): Promise<Practice[]> {
      const { data, error } = await supabase.from('practices').select('*').order('created_at', { ascending: false })
      if (error) throw error; return (data ?? []).map(toPractice)
    },
    async add(p: Omit<Practice, 'id'|'createdAt'>): Promise<Practice> {
      const { data, error } = await supabase.from('practices')
        .insert({ title: p.title, subject: p.subject, description: p.description, questions: p.questions, assigned_to: p.assignedTo, due_date: p.dueDate || null, is_active: p.isActive, lesson_id: p.lessonId || null })
        .select().single()
      if (error) throw error; return toPractice(data)
    },
    async delete(id: string) { const { error } = await supabase.from('practices').delete().eq('id', id); if (error) throw error },
  },

  submissions: {
    async getAll(): Promise<Submission[]> {
      const { data, error } = await supabase.from('submissions').select('*').order('submitted_at', { ascending: false })
      if (error) throw error; return (data ?? []).map(toSub)
    },
    async add(s: Omit<Submission, 'id'|'submittedAt'>): Promise<Submission> {
      const { data, error } = await supabase.from('submissions')
        .insert({ practice_id: s.practiceId, student_id: s.studentId, answers: s.answers, score: s.score ?? null, reviewed: s.reviewed, teacher_note: s.teacherNote ?? null, anti_cheat_flags: s.antiCheatFlags })
        .select().single()
      if (error) throw error; return toSub(data)
    },
    async update(s: Submission) {
      const { error } = await supabase.from('submissions').update({ score: s.score ?? null, reviewed: s.reviewed, teacher_note: s.teacherNote ?? null }).eq('id', s.id)
      if (error) throw error
    },
  },

  storage: {
    async uploadFile(file: File): Promise<{ url: string; name: string }> {
      const { data: { user } } = await supabase.auth.getUser()
      const uid  = user?.id ?? 'anon'
      const ext  = file.name.split('.').pop()
      const path = `${uid}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`
      const { error } = await supabase.storage.from('materials').upload(path, file)
      if (error) throw new Error(`Storage error: ${error.message}`)
      const { data } = supabase.storage.from('materials').getPublicUrl(path)
      return { url: data.publicUrl, name: file.name }
    },
  },
}

// ── Auth ─────────────────────────────────────────────────────────
export const auth = {
  async signIn(email: string, password: string) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) throw error; return data.session
  },
  async signOut() { await supabase.auth.signOut() },
  async getSession() { const { data } = await supabase.auth.getSession(); return data.session },
  onAuthChange(cb: (session: any) => void) {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, s) => cb(s))
    return () => subscription.unsubscribe()
  },
}

// ── Alumno (RPC en el servidor) ──────────────────────────────────
// Los alumnos no tienen acceso directo a las tablas: entran con el PIN,
// reciben un token y todo pasa por funciones que validan en el servidor.
// Las preguntas llegan sin correctOption y la nota se calcula allá.
export class StudentApiError extends Error {
  constructor(message: string, public code: 'session' | 'rate_limit' | 'duplicate' | 'unavailable' | 'invalid' | 'network') {
    super(message)
  }
}

function toStudentError(error: any): StudentApiError {
  const map: Record<string, StudentApiError['code']> = {
    PT401: 'session', PT429: 'rate_limit', PT409: 'duplicate', PT404: 'unavailable', PT400: 'invalid',
  }
  const code = map[error?.code as string]
  return code
    ? new StudentApiError(error.message, code)
    : new StudentApiError('Error de conexión. Intentá de nuevo.', 'network')
}

export interface StudentHome { practices: Practice[]; lessons: Lesson[]; doneIds: string[] }

export const studentApi = {
  async login(pin: string): Promise<{ token: string; student: Student } | null> {
    const { data, error } = await supabase.rpc('student_login', { p_pin: pin })
    if (error) throw toStudentError(error)
    return data ? { token: data.token, student: { ...data.student, pin: '' } } : null
  },
  async home(token: string): Promise<StudentHome> {
    const { data, error } = await supabase.rpc('student_home', { p_token: token })
    if (error) throw toStudentError(error)
    return {
      practices: (data.practices ?? []).map((p: any) => ({ ...p, description: p.description ?? '', dueDate: p.dueDate ?? undefined, lessonId: p.lessonId ?? undefined, assignedTo: [] })),
      lessons:   (data.lessons ?? []).map((l: any) => ({ ...l, content: l.content ?? undefined, fileUrl: l.fileUrl ?? undefined, fileName: l.fileName ?? undefined, youtubeUrl: l.youtubeUrl ?? undefined, pageImages: l.pageImages ?? undefined, assignedTo: [] })),
      doneIds:   data.doneIds ?? [],
    }
  },
  async submit(token: string, practiceId: string, answers: Answer[], flags: string[]): Promise<void> {
    const { error } = await supabase.rpc('submit_practice', {
      p_token: token, p_practice_id: practiceId, p_answers: answers, p_flags: flags,
    })
    if (error) throw toStudentError(error)
  },
}

// ── Helpers ──────────────────────────────────────────────────────
// Solo se pueden extraer preguntas de lecciones con PDF.
export const hasPdf = (l: Lesson) =>
  !!l.fileUrl && (l.fileName ?? l.fileUrl).toLowerCase().split('?')[0].endsWith('.pdf')

// Puntos de opción múltiple ya acertados en una entrega (para prellenar la revisión).
export function autoScore(practice: Practice | undefined, sub: Submission): number {
  if (!practice) return 0
  return practice.questions.reduce((acc, q) => {
    if (q.type !== 'multiple') return acc
    const ans = sub.answers.find(a => a.questionId === q.id)
    return ans?.value === q.correctOption ? acc + (Number(q.points) || 0) : acc
  }, 0)
}

// ── Question Images ───────────────────────────────────────────────
export interface QuestionImage {
  id: string
  examKey: string
  fromQ: number
  toQ: number
  imageUrl: string
  imageName: string
  createdAt: string
}

const toQImage = (r: any): QuestionImage => ({
  id: r.id, examKey: r.exam_key, fromQ: r.from_q, toQ: r.to_q,
  imageUrl: r.image_url, imageName: r.image_name, createdAt: r.created_at,
})

// Add to db object — extend at runtime
export const qImages = {
  async add(q: Omit<QuestionImage, 'id'|'createdAt'>): Promise<QuestionImage> {
    const { data, error } = await supabase.from('question_images')
      .insert({ exam_key: q.examKey, from_q: q.fromQ, to_q: q.toQ, image_url: q.imageUrl, image_name: q.imageName })
      .select().single()
    if (error) throw error; return toQImage(data)
  },

  async forExam(examKey: string): Promise<QuestionImage[]> {
    const { data, error } = await supabase.from('question_images')
      .select('*').eq('exam_key', examKey)
    if (error) throw error; return (data ?? []).map(toQImage)
  },

  async deleteForExam(examKey: string) {
    const { error } = await supabase.from('question_images').delete().eq('exam_key', examKey)
    if (error) throw error
  },

  async importZip(zipFile: File, examKey: string): Promise<{ ok: number; skipped: string[] }> {
    const MIME: Record<string, string> = {
      png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
    }
    const zip = await JSZip.loadAsync(zipFile)
    await qImages.deleteForExam(examKey)            // evita duplicados al reimportar

    const skipped: string[] = []
    let ok = 0

    for (const [path, entry] of Object.entries(zip.files)) {
      if (entry.dir || path.includes('__MACOSX')) continue
      const name = path.split('/').pop() ?? path
      const ext  = name.split('.').pop()?.toLowerCase() ?? ''
      if (name.startsWith('.') || !MIME[ext]) continue

      const base  = name.replace(/\.[^.]+$/, '')
      const lead  = /^(\d+)/.exec(base)
      const range = qImages.parseRange(base) ?? (lead ? { from: +lead[1], to: +lead[1] } : null)
      if (!range) { skipped.push(name); continue }

      const blob = await entry.async('blob')
      const { url } = await db.storage.uploadFile(new File([blob], name, { type: MIME[ext] }))
      await qImages.add({
        examKey, fromQ: range.from, toQ: range.to, imageUrl: url, imageName: name,
      })
      ok++
    }
    return { ok, skipped }
  },

  // Find image that covers question number N
  findForQuestion(images: QuestionImage[], questionNum: number): QuestionImage | undefined {
    return images.find(img => questionNum >= img.fromQ && questionNum <= img.toQ)
  },

  // Parse filename like "q11_12" or "q21_22_23" → { from: 11, to: 12 } or { from: 21, to: 23 }
  // Also handles old format "preguntas_21_a_23"
  parseRange(filename: string): { from: number; to: number } | null {
    // New format: q11_12.png or q21_22_23.png
    const newFmt = filename.match(/^q(\d+(?:_\d+)*)/)
    if (newFmt) {
      const nums = newFmt[1].split('_').map(Number)
      return { from: Math.min(...nums), to: Math.max(...nums) }
    }
    // Old format: preguntas_21_a_23
    const oldFmt = filename.match(/preguntas?[_\s]+(\d+)[_\s]+a[_\s]+(\d+)/i)
    if (oldFmt) return { from: parseInt(oldFmt[1]), to: parseInt(oldFmt[2]) }
    // Single: pregunta_5
    const single = filename.match(/preguntas?[_\s]+(\d+)/i)
    if (single) { const n = parseInt(single[1]); return { from: n, to: n } }
    return null
  },

  // Normalize folder+filename to a consistent exam key
  // Both PDF ZIP and image ZIP use same logic: normalize(folder_filename)
  buildExamKey(input: string): string {
    return input
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // remove accents
      .toLowerCase()
      .replace(/\.pdf$/i, '')           // remove .pdf extension
      .replace(/[^a-z0-9]+/g, '_')      // non-alphanumeric → _
      .replace(/_+/g, '_')              // collapse underscores
      .replace(/^_|_$/g, '')            // trim
  },
}