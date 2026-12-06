// Archivos del bucket privado "materials".
//
// En la base quedan guardadas URLs del estilo
//   https://db.edevcr.com/storage/v1/object/public/materials/<ruta>
// Ya no sirven para abrir el archivo: son solo el identificador. Para
// mostrarlo se pide un enlace firmado que vence a los 10 minutos:
//   * la profe lo firma con su sesión (storage.createSignedUrls);
//   * el alumno lo pide a la edge function educlass-files con su token,
//     que solo firma los archivos de sus lecciones y prácticas.
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode, CSSProperties } from 'react'
import { supabase } from './supabase'
import { openPdf } from './pdfExtract'
import { Loader2, AlertTriangle } from 'lucide-react'

const BUCKET     = 'materials'
const EXPIRES_IN = 600                 // segundos
const REUSE_MS   = (EXPIRES_IN - 60) * 1000

export function storagePath(url: string | undefined | null): string | null {
  if (!url) return null
  const m = /\/materials\/([^?#]+)/.exec(url)
  return m ? decodeURIComponent(m[1]) : null
}

type SignFn = (paths: string[]) => Promise<Record<string, string>>

export class FileAccessError extends Error {
  constructor(message: string, public sessionExpired = false) { super(message) }
}

// Agrupa los pedidos de un mismo instante en una sola llamada y recuerda
// los enlaces mientras sigan vigentes.
export function createResolver(sign: SignFn) {
  const cache = new Map<string, { url: string; until: number }>()
  let queue: { path: string; resolve: (u: string | null) => void; reject: (e: unknown) => void }[] = []
  let scheduled = false

  const flush = async () => {
    const batch = queue; queue = []; scheduled = false
    const paths = [...new Set(batch.map(b => b.path))]
    try {
      const urls = await sign(paths)
      const until = Date.now() + REUSE_MS
      for (const [p, u] of Object.entries(urls)) cache.set(p, { url: u, until })
      batch.forEach(b => b.resolve(urls[b.path] ?? null))
    } catch (e) { batch.forEach(b => b.reject(e)) }
  }

  return (url: string): Promise<string | null> => {
    const path = storagePath(url)
    if (!path) return Promise.resolve(url)            // no es de materials: se usa tal cual
    const hit = cache.get(path)
    if (hit && hit.until > Date.now()) return Promise.resolve(hit.url)
    return new Promise((resolve, reject) => {
      queue.push({ path, resolve, reject })
      if (!scheduled) { scheduled = true; setTimeout(flush, 0) }
    })
  }
}

export type Resolver = ReturnType<typeof createResolver>

export const teacherResolver: Resolver = createResolver(async paths => {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(paths, EXPIRES_IN)
  if (error) throw new FileAccessError(error.message)
  const out: Record<string, string> = {}
  for (const d of data ?? []) if (d.signedUrl && d.path) out[d.path] = d.signedUrl
  return out
})

export function studentResolver(token: string): Resolver {
  return createResolver(async paths => {
    const { data, error } = await supabase.functions.invoke('educlass-files', { body: { token, paths } })
    if (error) {
      const status = (error as any)?.context?.status
      throw new FileAccessError(
        status === 401 ? 'Tu sesión venció. Volvé a ingresar tu PIN.' : 'No se pudo cargar el archivo.',
        status === 401,
      )
    }
    return data?.urls ?? {}
  })
}

const FilesContext = createContext<Resolver>(teacherResolver)
export function FilesProvider({ resolver, children }: { resolver: Resolver; children: ReactNode }) {
  return <FilesContext.Provider value={resolver}>{children}</FilesContext.Provider>
}
export const useResolver = () => useContext(FilesContext)

export function useSignedUrl(url: string | undefined | null) {
  const resolve = useResolver()
  const [state, setState] = useState<{ url: string | null; error: string | null }>({ url: null, error: null })
  useEffect(() => {
    if (!url) { setState({ url: null, error: null }); return }
    let alive = true
    setState({ url: null, error: null })
    resolve(url)
      .then(u => alive && setState({ url: u, error: u ? null : 'Archivo no disponible' }))
      .catch(e => alive && setState({ url: null, error: e?.message ?? 'No se pudo cargar el archivo' }))
    return () => { alive = false }
  }, [url, resolve])
  return state
}

// Imagen guardada en materials (o una URL local/blob, que se usa tal cual).
export function SecureImage({ url, alt, className, style }: {
  url: string; alt?: string; className?: string; style?: CSSProperties
}) {
  const { url: src, error } = useSignedUrl(url)
  if (error) return <div className="file-error"><AlertTriangle size={13}/> {error}</div>
  if (!src)  return <div className="file-loading"><Loader2 size={16} className="spin"/></div>
  return <img src={src} alt={alt} className={className} style={style}
              draggable={false} onContextMenu={e => e.preventDefault()}/>
}

// Abre un archivo en otra pestaña con un enlace firmado (para la profe).
export async function openSignedFile(resolve: Resolver, url: string) {
  const win = window.open('', '_blank')               // abrir ya, dentro del clic, para que no lo bloqueen
  try {
    const signed = await resolve(url)
    if (!signed) throw new Error('Archivo no disponible')
    if (win) win.location.href = signed; else window.location.href = signed
  } catch (e: any) {
    win?.close()
    alert('No se pudo abrir el archivo:\n' + (e?.message ?? e))
  }
}

// Visor de PDF dentro de la página: dibuja cada hoja en un canvas, sin
// enlace ni botón de descarga.
export function PdfViewer({ url, maxPages = 60 }: { url: string; maxPages?: number }) {
  const { url: src, error: signError } = useSignedUrl(url)
  const boxRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [msg, setMsg] = useState('')
  const [pages, setPages] = useState(0)

  useEffect(() => {
    if (!src || !boxRef.current) return
    let cancelled = false
    const box = boxRef.current
    box.innerHTML = ''
    setStatus('loading')
    ;(async () => {
      try {
        const pdf = await openPdf(src)
        const total = Math.min(pdf.numPages, maxPages)
        setPages(pdf.numPages)
        const width = box.clientWidth || 800
        const ratio = Math.min(window.devicePixelRatio || 1, 2)
        for (let i = 1; i <= total && !cancelled; i++) {
          const page = await pdf.getPage(i)
          const base = page.getViewport({ scale: 1 })
          const viewport = page.getViewport({ scale: (width / base.width) * ratio })
          const canvas = document.createElement('canvas')
          canvas.width = viewport.width
          canvas.height = viewport.height
          canvas.className = 'pdf-page'
          canvas.oncontextmenu = e => e.preventDefault()
          box.appendChild(canvas)
          await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise
          if (i === 1 && !cancelled) setStatus('ready')
        }
        await pdf.destroy()
      } catch (e: any) {
        if (!cancelled) { setStatus('error'); setMsg(e?.message ?? 'No se pudo mostrar el documento') }
      }
    })()
    return () => { cancelled = true }
  }, [src, maxPages])

  const error = signError ?? (status === 'error' ? msg : null)
  return (
    <div className="pdf-viewer" onContextMenu={e => e.preventDefault()}>
      {error && <div className="file-error"><AlertTriangle size={13}/> {error}</div>}
      {!error && status === 'loading' && <div className="file-loading"><Loader2 size={18} className="spin"/> Cargando documento…</div>}
      <div ref={boxRef} className="pdf-pages"/>
      {pages > maxPages && <p className="hint-text">Se muestran las primeras {maxPages} de {pages} páginas.</p>}
    </div>
  )
}
