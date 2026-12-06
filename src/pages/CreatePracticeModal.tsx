import { useState, useEffect, useRef } from 'react'
import JSZip from 'jszip'
import type { Lesson, Student, Question, Subject } from '../lib/data'
import { db } from '../lib/data'
import { teacherResolver } from '../lib/files'
import { extractTextFromUrl, extractTextFromFile } from '../lib/pdfExtract'
import { parseQuestionsFromText } from '../lib/pdfParse'
import { X, Loader2, AlertTriangle, Check, Trash2, Plus, Edit3, Image, Images } from 'lucide-react'

// Un solo modal para crear prácticas desde cualquier pestaña:
//   * lesson → extrae las preguntas del PDF de la lección (Biblioteca, Lecciones, Prácticas)
//   * file   → extrae las preguntas de un PDF subido en el momento (Prácticas)
//   * nada   → práctica manual, empieza con una pregunta vacía (Prácticas)
// Las imágenes se cargan acá mismo (ZIP o varias imágenes), se asignan solas
// por el número del nombre del archivo y se suben recién al guardar.

const SUBJECTS: Subject[] = ['Matemáticas', 'Español', 'Ciencias', 'Estudios Sociales', 'Inglés']
const IMG_EXT: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }

interface Props {
  lesson?: Lesson
  file?: File
  lessons: Lesson[]
  students: Student[]
  initialSubject?: Subject
  onClose: () => void
  onSaved: () => void
}
type Step = 'extracting' | 'review' | 'saving' | 'done' | 'error'

interface PoolImage { key: string; name: string; file: File; preview: string; from?: number; to?: number }

const uid = () => Math.random().toString(36).slice(2, 10)

// Número(s) de pregunta a partir del nombre del archivo:
//   5.png, 05.jpg, q5, Q5, P5, p-5, pregunta 5, pregunta_5 → 5
//   21-23, 21_a_23, 21 al 23, q21_22_23              → 21 a 23
// Se ignora un "(1)" final (copias) y los números grandes (fechas, IMG_2024…).
export function imageNumbers(fileName: string): { from: number; to: number } | null {
  const base = fileName.split('/').pop()!.replace(/\.[^.]+$/, '').replace(/\s*\(\d+\)\s*$/, '')
  const range = /(\d{1,3})\s*(?:-|–|_a_|_al_|\s+al?\s+)\s*(\d{1,3})(?!\d)/i.exec(base)
  if (range) {
    const from = +range[1], to = +range[2]
    if (from >= 1 && to >= from && to - from <= 20) return { from, to }
  }
  const nums = (base.match(/\d+/g) ?? []).map(Number).filter(n => n >= 1 && n <= 300)
  if (nums.length === 1) return { from: nums[0], to: nums[0] }
  if (nums.length > 1 && nums.every((n, i) => i === 0 || n === nums[i - 1] + 1)) {
    return { from: nums[0], to: nums[nums.length - 1] }
  }
  return null
}

const blankQuestion = (subject: Subject): Question => {
  const isMath = subject === 'Matemáticas'
  return { id: uid(), text: '', points: isMath ? 10 : 5, type: isMath ? 'open' : 'multiple',
           options: isMath ? undefined : ['', '', '', ''], correctOption: 0 }
}

export default function CreatePracticeModal({ lesson, file, lessons, students, initialSubject, onClose, onSaved }: Props) {
  const manual = !lesson && !file
  const sourceName = lesson?.title ?? file?.name ?? 'Práctica manual'
  const startSubject = lesson?.subject ?? initialSubject ?? 'Matemáticas'
  const firstQ = useRef<Question>(blankQuestion(startSubject))

  const [step, setStep]               = useState<Step>(manual ? 'review' : 'extracting')
  const [progress, setProgress]       = useState('')
  const [questions, setQuestions]     = useState<Question[]>(manual ? [firstQ.current] : [])
  const [nums, setNums]               = useState<Record<string, number>>({})   // número original en el PDF
  const [editingQ, setEditingQ]       = useState<string | null>(manual ? firstQ.current.id : null)
  const [error, setError]             = useState('')
  const [subject, setSubject]         = useState<Subject>(startSubject)
  const [title, setTitle]             = useState(
    lesson ? `Práctica · ${lesson.title}` : file ? `Práctica · ${file.name.replace(/\.pdf$/i, '')}` : ''
  )
  const [description, setDescription] = useState(
    lesson ? `Basada en: ${lesson.fileName ?? lesson.title}` : file ? `Basada en: ${file.name}` : ''
  )
  const [lessonId, setLessonId]       = useState(lesson?.id ?? '')
  const [dueDate, setDueDate]         = useState('')
  const [assignedTo, setAssignedTo]   = useState<string[]>([])
  const [answered, setAnswered]       = useState<Set<string>>(new Set())
  const [pool, setPool]               = useState<PoolImage[]>([])
  const [assign, setAssign]           = useState<Record<string, string>>({})  // qId → key de imagen
  const [loadingImgs, setLoadingImgs] = useState(false)
  const [imgMsg, setImgMsg]           = useState('')
  const imgInputRef = useRef<HTMLInputElement>(null)
  const poolRef = useRef<PoolImage[]>([])
  poolRef.current = pool

  const started = useRef(false)
  useEffect(() => {
    if (manual || started.current) return
    started.current = true
    startProcess()
  }, [])
  useEffect(() => () => poolRef.current.forEach(p => URL.revokeObjectURL(p.preview)), [])

  async function startProcess() {
    setStep('extracting'); setError('')
    try {
      setProgress('Extrayendo texto del PDF...')
      let pdfText = ''
      if (file) {
        pdfText = await extractTextFromFile(file)
      } else if (lesson?.fileUrl) {
        const signed = await teacherResolver(lesson.fileUrl)
        if (!signed) throw new Error('No se encontró el PDF de esta lección.')
        pdfText = await extractTextFromUrl(signed)
      } else {
        throw new Error('Esta lección no tiene PDF.')
      }
      if (!pdfText || pdfText.trim().length < 100) {
        throw new Error('No se pudo extraer texto del PDF. ¿Es un PDF escaneado (solo imágenes)? Podés crear la práctica de forma manual con "Nueva práctica" en la pestaña Prácticas.')
      }

      setProgress('Buscando preguntas...')
      const parsed = parseQuestionsFromText(pdfText)
      if (parsed.length === 0) {
        throw new Error('No se encontraron preguntas numeradas en el PDF. Podés crear la práctica de forma manual con "Nueva práctica" en la pestaña Prácticas.')
      }

      const isMath = subject === 'Matemáticas'
      const n: Record<string, number> = {}
      const qs: Question[] = parsed.map(p => {
        const id = uid()
        n[id] = p.num
        return {
          id,
          text:          p.text,
          type:          (isMath && p.options.length === 0) ? 'open' : 'multiple',
          options:       p.options.length >= 2 ? p.options.slice(0, 5) : ['', '', '', ''],
          correctOption: 0,
          points:        isMath ? 10 : 5,
        }
      })
      setNums(n); setQuestions(qs); setStep('review')
    } catch (e: any) {
      setError(e.message ?? 'Error procesando el PDF')
      setStep('error')
    }
  }

  const qNumber = (q: Question, idx: number) => nums[q.id] ?? idx + 1

  const updateQ = (id: string, patch: Partial<Question>) =>
    setQuestions(prev => prev.map(q => q.id === id ? { ...q, ...patch } : q))
  const removeQ = (id: string) => {
    setQuestions(prev => prev.filter(q => q.id !== id))
    setAssign(a => { const rest = { ...a }; delete rest[id]; return rest })
  }
  const addQ = () => {
    const q = blankQuestion(subject)
    setQuestions(prev => [...prev, q]); setEditingQ(q.id)
  }
  const setType = (q: Question, type: Question['type']) =>
    updateQ(q.id, type === 'multiple'
      ? { type, options: q.options?.length ? q.options : ['', '', '', ''], correctOption: q.correctOption ?? 0 }
      : { type })
  const markCorrect = (qId: string, oi: number) => {
    updateQ(qId, { correctOption: oi }); setAnswered(s => new Set(s).add(qId))
  }

  // ── Imágenes ─────────────────────────────────────────────────────
  async function readImages(files: File[]): Promise<PoolImage[]> {
    const out: PoolImage[] = []
    const add = (name: string, f: File) => {
      const r = imageNumbers(name)
      out.push({ key: uid(), name, file: f, preview: URL.createObjectURL(f), from: r?.from, to: r?.to })
    }
    for (const f of files) {
      if (/\.zip$/i.test(f.name)) {
        const zip = await JSZip.loadAsync(f)
        for (const [path, entry] of Object.entries(zip.files)) {
          const name = path.split('/').pop() ?? path
          const ext  = name.split('.').pop()?.toLowerCase() ?? ''
          if (entry.dir || path.includes('__MACOSX') || name.startsWith('.') || !IMG_EXT[ext]) continue
          const blob = await entry.async('blob')
          add(name, new File([blob], name, { type: IMG_EXT[ext] }))
        }
      } else if (IMG_EXT[f.name.split('.').pop()?.toLowerCase() ?? '']) {
        add(f.name, f)
      }
    }
    return out.sort((a, b) => (a.from ?? 9999) - (b.from ?? 9999) || a.name.localeCompare(b.name))
  }

  const loadImages = async (files: File[]) => {
    if (!files.length) return
    setLoadingImgs(true); setImgMsg('')
    try {
      const imgs = await readImages(files)
      if (imgs.length === 0) { setImgMsg('No se encontraron imágenes (PNG, JPG, WEBP o GIF).'); return }
      // Asignación automática por número (solo preguntas que todavía no tienen imagen).
      const next = { ...assign }
      let matched = 0
      questions.forEach((q, idx) => {
        if (next[q.id]) return
        const n = qNumber(q, idx)
        const img = imgs.find(i => i.from !== undefined && n >= i.from && n <= i.to!)
        if (img) { next[q.id] = img.key; matched++ }
      })
      setPool(p => [...p, ...imgs]); setAssign(next)
      const noNum = imgs.filter(i => i.from === undefined).length
      setImgMsg(`${imgs.length} imagen(es) cargada(s) · ${matched} pregunta(s) con imagen asignada` +
        (noNum ? ` · ${noNum} sin número en el nombre` : ''))
    } catch (e: any) {
      setImgMsg('No se pudieron leer las imágenes: ' + (e?.message ?? e))
    } finally { setLoadingImgs(false) }
  }

  const addSingleImage = async (qId: string, f: File) => {
    const [img] = await readImages([f])
    if (!img) { alert('Ese archivo no es una imagen compatible.'); return }
    setPool(p => [...p, img]); setAssign(a => ({ ...a, [qId]: img.key }))
  }

  const removePoolImage = (key: string) => {
    const img = pool.find(p => p.key === key)
    if (img) URL.revokeObjectURL(img.preview)
    setPool(p => p.filter(x => x.key !== key))
    setAssign(a => Object.fromEntries(Object.entries(a).filter(([, k]) => k !== key)))
  }

  const setQuestionImage = (qId: string, key: string) => setAssign(a => {
    const next = { ...a }
    if (key) next[qId] = key; else delete next[qId]
    return next
  })

  const usedKeys   = new Set(Object.values(assign))
  const unassigned = pool.filter(p => !usedKeys.has(p.key))
  const poolByKey: Record<string, PoolImage> = Object.fromEntries(pool.map(p => [p.key, p]))

  // ── Guardar ──────────────────────────────────────────────────────
  const save = async () => {
    if (!title.trim())           { alert('El título es requerido'); return }
    if (questions.length === 0)  { alert('Necesitás al menos una pregunta'); return }
    if (assignedTo.length === 0) { alert('Asigná a al menos un alumno'); return }

    const bad = questions.findIndex(q =>
      !q.text.trim() ||
      (q.type === 'multiple' && (
        (q.options?.filter(o => o.trim()).length ?? 0) < 2 ||
        !q.options?.[q.correctOption ?? 0]?.trim()
      ))
    )
    if (bad !== -1) {
      alert(`La pregunta P${bad + 1} tiene el enunciado vacío, menos de 2 opciones o la respuesta correcta vacía. Editala o eliminala.`)
      setEditingQ(questions[bad].id)
      return
    }

    const missing = questions.filter(q => q.type === 'multiple' && !answered.has(q.id))
    if (missing.length && !confirm(`${missing.length} pregunta(s) no tienen la respuesta correcta confirmada (quedan con la opción marcada, por defecto A). ¿Guardar igual?`)) return

    setStep('saving')
    try {
      // Subir solo las imágenes asignadas, una vez cada una.
      const urls: Record<string, string> = {}
      const keys = [...new Set(Object.values(assign))]
      for (let i = 0; i < keys.length; i++) {
        setProgress(`Subiendo imágenes ${i + 1}/${keys.length}...`)
        urls[keys[i]] = (await db.storage.uploadFile(poolByKey[keys[i]].file)).url
      }
      setProgress('Guardando práctica...')

      const clean: Question[] = questions.map(q => {
        const base: Question = { ...q, imageUrl: assign[q.id] ? urls[assign[q.id]] : q.imageUrl }
        if (q.type !== 'multiple') { delete base.options; delete base.correctOption; return base }
        // Quitar opciones vacías sin perder cuál es la correcta.
        const correctText = q.options![q.correctOption ?? 0]
        const opts = q.options!.filter(o => o.trim())
        return { ...base, options: opts, correctOption: Math.max(0, opts.indexOf(correctText)) }
      })

      await db.practices.add({
        title: title.trim(), subject, description, questions: clean,
        assignedTo, dueDate: dueDate || undefined,
        isActive: true, lessonId: lessonId || undefined,
      })
      setStep('done')
      setTimeout(() => { onSaved(); onClose() }, 1200)
    } catch (e: any) {
      setError(e.message ?? 'Error guardando'); setStep('error')
    }
  }

  const totalPoints = questions.reduce((a, q) => a + (Number(q.points) || 0), 0)
  const withImages  = questions.filter(q => assign[q.id] || q.imageUrl).length
  const allSelected = students.length > 0 && assignedTo.length === students.length

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && step !== 'saving' && onClose()}>
      <div className="modal-card modal-large">
        <div className="modal-header">
          <div>
            <h3>Crear práctica</h3>
            <p className="modal-subtitle" style={{padding:0,marginTop:4}}>{sourceName}</p>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={step === 'saving'}><X size={18}/></button>
        </div>

        {step === 'extracting' && (
          <div className="modal-loading">
            <Loader2 size={32} className="spin"/>
            <p className="ai-progress-text">{progress}</p>
          </div>
        )}

        {step === 'error' && (
          <div className="modal-body">
            <div className="error-msg" style={{marginBottom:16}}>
              <AlertTriangle size={16}/> {error}
            </div>
            <div className="form-actions">
              <button className="btn-outline" onClick={onClose}>Cerrar</button>
              {questions.length > 0
                ? <button className="btn-primary" onClick={() => setStep('review')}>Volver a la práctica</button>
                : !manual && <button className="btn-primary" onClick={startProcess}>Reintentar</button>}
            </div>
          </div>
        )}

        {step === 'done' && (
          <div className="modal-loading">
            <Check size={48} style={{color:'var(--success)'}}/>
            <p style={{fontWeight:600,fontSize:16}}>¡Práctica creada!</p>
          </div>
        )}

        {step === 'saving' && (
          <div className="modal-loading"><Loader2 size={32} className="spin"/><p>{progress || 'Guardando...'}</p></div>
        )}

        {step === 'review' && (
          <>
            <div className="modal-body">
              <div className="create-practice-meta">
                <div className="field full"><label>Título</label>
                  <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Fracciones – Práctica 1"/>
                </div>
                <div className="field"><label>Materia</label>
                  <select value={subject} onChange={e => setSubject(e.target.value as Subject)}>
                    {SUBJECTS.map(s => <option key={s}>{s}</option>)}
                  </select>
                </div>
                <div className="field"><label>Fecha límite (opcional)</label>
                  <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)}/>
                </div>
                <div className="field full"><label>Lección asociada (opcional — el alumno la ve antes de responder)</label>
                  <select value={lessonId} onChange={e => setLessonId(e.target.value)}>
                    <option value="">Sin lección asociada</option>
                    {lessons.map(l => <option key={l.id} value={l.id}>{l.title}</option>)}
                  </select>
                </div>
                <div className="field full"><label>Descripción</label>
                  <textarea rows={2} value={description} onChange={e => setDescription(e.target.value)} placeholder="Instrucciones para el alumno..."/>
                </div>
              </div>

              <div className="field full" style={{marginBottom:20}}>
                <label>Asignar a alumnos</label>
                <div className="assign-grid">
                  {students.length === 0
                    ? <span className="hint-text">Registrá alumnos primero.</span>
                    : <>
                        <label className="assign-chip select-all" onClick={() => setAssignedTo(allSelected ? [] : students.map(s => s.id))}>
                          {allSelected ? 'Deseleccionar todos' : 'Seleccionar todos'}
                        </label>
                        {students.map(s => (
                          <label key={s.id} className={`assign-chip ${assignedTo.includes(s.id)?'selected':''}`}>
                            <input type="checkbox" checked={assignedTo.includes(s.id)}
                              onChange={e => setAssignedTo(prev =>
                                e.target.checked ? [...prev, s.id] : prev.filter(x => x !== s.id)
                              )}/>
                            {s.firstName} {s.lastName}
                          </label>
                        ))}
                      </>
                  }
                </div>
              </div>

              {/* Imágenes */}
              <div className="img-loader">
                <div className="img-loader-top">
                  <div>
                    <strong><Images size={15}/> Imágenes de las preguntas</strong>
                    <p className="hint-text">
                      Subí un ZIP o varias imágenes. Cada una se asigna a la pregunta con el mismo número
                      en el nombre: <code>5.png</code>, <code>q5.jpg</code>, <code>P5.png</code>, <code>pregunta 5.png</code>;
                      para varias preguntas, <code>21-23.png</code>.
                    </p>
                  </div>
                  <button className="btn-outline" onClick={() => imgInputRef.current?.click()} disabled={loadingImgs}>
                    {loadingImgs ? <><Loader2 size={14} className="spin"/> Leyendo…</> : <><Image size={14}/> Cargar imágenes</>}
                  </button>
                  <input ref={imgInputRef} type="file" multiple accept=".zip,image/*" style={{display:'none'}}
                    onChange={e => { loadImages(Array.from(e.target.files ?? [])); e.target.value = '' }}/>
                </div>
                {imgMsg && <p className="img-loader-msg">{imgMsg}</p>}
                {unassigned.length > 0 && (
                  <div className="img-pool">
                    <p className="hint-text" style={{color:'var(--warning)'}}>⚠ Sin asignar ({unassigned.length}) — elegílas en la pregunta que corresponda:</p>
                    <div className="img-pool-grid">
                      {unassigned.map(img => (
                        <div key={img.key} className="img-thumb" title={img.name}>
                          <img src={img.preview} alt={img.name}/>
                          <span>{img.name}</span>
                          <button className="icon-btn danger sm" onClick={() => removePoolImage(img.key)} title="Quitar"><X size={12}/></button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="ai-generated-banner">
                <Check size={14} style={{color:'var(--success)'}}/>
                <span>
                  <strong>{questions.length} pregunta{questions.length !== 1 ? 's' : ''}</strong> · {totalPoints} pts
                  {withImages > 0 && <> · <strong>{withImages}</strong> con imagen 🖼️</>}
                </span>
                <button className="btn-outline sm" onClick={addQ}><Plus size={12}/> Agregar pregunta</button>
              </div>

              <div className="questions-list" style={{marginTop:12}}>
                {questions.map((q, idx) => {
                  const img = assign[q.id] ? poolByKey[assign[q.id]] : undefined
                  const editing = editingQ === q.id
                  const pdfNum = nums[q.id]
                  return (
                  <div className="question-card" key={q.id}>
                    <div className="q-header">
                      <span className="q-num">P{idx+1}{pdfNum !== undefined && pdfNum !== idx + 1 ? ` (n.º ${pdfNum} en el PDF)` : ''} · {q.type==='open'?'Desarrollo':'Opción múltiple'}</span>
                      <div style={{display:'flex',gap:6,alignItems:'center'}}>
                        <div className="field-inline"><label>Pts</label>
                          <input type="number" min={1} max={100} value={q.points} style={{width:56}}
                            onChange={e => updateQ(q.id,{points:+e.target.value})}/>
                        </div>
                        <label className="icon-btn" title="Subir una imagen para esta pregunta" style={{cursor:'pointer'}}>
                          <Image size={14}/>
                          <input type="file" accept="image/*" style={{display:'none'}}
                            onChange={e => { const f=e.target.files?.[0]; if(f) addSingleImage(q.id,f); e.target.value='' }}/>
                        </label>
                        <button className={`icon-btn ${editing ? 'active-img-btn' : ''}`} title="Editar" onClick={() => setEditingQ(editing?null:q.id)}><Edit3 size={14}/></button>
                        <button className="icon-btn danger sm" title="Eliminar pregunta" onClick={() => removeQ(q.id)}><Trash2 size={14}/></button>
                      </div>
                    </div>

                    {(img || pool.length > 0) && (
                      <div className="q-image-row">
                        {img && <div className="q-image-preview"><img src={img.preview} alt="Figura"/></div>}
                        {pool.length > 0 && (
                          <select value={assign[q.id] ?? ''} onChange={e => setQuestionImage(q.id, e.target.value)}>
                            <option value="">Sin imagen</option>
                            {pool.map(p => <option key={p.key} value={p.key}>{p.name}{usedKeys.has(p.key) && assign[q.id] !== p.key ? ' (ya usada)' : ''}</option>)}
                          </select>
                        )}
                      </div>
                    )}

                    <label className="sandbox-toggle-label" style={{marginTop:8}}>
                      <input type="checkbox" checked={q.hasSandbox ?? false}
                        onChange={e => updateQ(q.id, { hasSandbox: e.target.checked })}/>
                      <span>🎨 Habilitar sandbox (texto + dibujo libre)</span>
                    </label>

                    {editing ? (
                      <>
                        <div className="q-type-toggle">
                          <button className={q.type==='multiple'?'active':''} onClick={() => setType(q,'multiple')}>Opción múltiple</button>
                          <button className={q.type==='open'?'active':''} onClick={() => setType(q,'open')}>Desarrollo</button>
                        </div>
                        <textarea rows={3} className="q-input" value={q.text}
                          onChange={e => updateQ(q.id,{text:e.target.value})} placeholder="Enunciado"/>
                        {q.type==='multiple' && q.options && (
                          <div className="options-builder">
                            {q.options.map((opt,oi) => (
                              <div key={oi} className="opt-row">
                                {/* onClick (no onChange): también confirma la opción que ya estaba marcada */}
                                <input type="radio" name={`correct-${q.id}`} checked={q.correctOption===oi} readOnly
                                  onClick={() => markCorrect(q.id, oi)}/>
                                <span className="opt-letter">{String.fromCharCode(65+oi)}</span>
                                <input type="text" value={opt} placeholder={`Opción ${String.fromCharCode(65+oi)}`}
                                  onChange={e => { const opts=[...(q.options??[])]; opts[oi]=e.target.value; updateQ(q.id,{options:opts}) }}/>
                                {q.options!.length > 2 && (
                                  <button className="icon-btn sm" title="Quitar opción" onClick={() => {
                                    const opts = q.options!.filter((_, k) => k !== oi)
                                    const c = q.correctOption ?? 0
                                    updateQ(q.id, { options: opts, correctOption: c === oi ? 0 : c > oi ? c - 1 : c })
                                  }}><X size={12}/></button>
                                )}
                              </div>
                            ))}
                            {q.options.length < 5 && (
                              <button className="btn-outline sm" onClick={() => updateQ(q.id, { options: [...q.options!, ''] })}><Plus size={12}/> Opción</button>
                            )}
                            <p className="hint-text">Círculo = respuesta correcta</p>
                          </div>
                        )}
                        <button className="btn-outline sm" style={{marginTop:8}} onClick={() => setEditingQ(null)}>
                          <Check size={12}/> Listo
                        </button>
                      </>
                    ) : (
                      <>
                        <p className="q-text">{q.text || <em style={{color:'var(--muted)'}}>Sin enunciado — tocá ✏️ para escribirlo</em>}</p>
                        {q.type==='multiple' && !answered.has(q.id) && (
                          <p className="hint-text" style={{color:'var(--warning)'}}>⚠ Respuesta correcta sin confirmar (por defecto A) — tocá ✏️ y marcá el círculo</p>
                        )}
                        {q.type==='multiple' && q.options && (
                          <div className="options-list" style={{pointerEvents:'none'}}>
                            {q.options.map((opt,oi) => (
                              <div key={oi} className={`option-label ${oi===q.correctOption?'selected':''}`}>
                                <span className="opt-letter">{String.fromCharCode(65+oi)}</span>
                                {opt||<em style={{color:'var(--muted)'}}>Vacía</em>}
                                {oi===q.correctOption && <span style={{marginLeft:'auto',fontSize:11,color:'var(--success)'}}>✓</span>}
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )})}
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn-outline" onClick={onClose}>Cancelar</button>
              <button className="btn-primary" onClick={save}>
                <Check size={15}/> Guardar práctica ({questions.length} preguntas · {totalPoints} pts)
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
