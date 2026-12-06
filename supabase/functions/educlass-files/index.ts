// EduClass · enlaces firmados para alumnos
//
// POST /functions/v1/educlass-files   { token, paths: string[] }
//   → { urls: { [path]: signedUrl } }
//
// El alumno no tiene cuenta de Auth: se identifica con el token de
// educlass.student_login. Solo se firman las rutas que
// educlass.student_file_paths(token) devuelve para ese alumno; el resto
// se ignora. Los enlaces vencen a los 10 minutos.
//
// Despliegue (self-hosted): copiar esta carpeta a
//   ~/supabase/docker/volumes/functions/educlass-files/
// El router "main" la sirve sin reiniciar nada.

const API_URL     = Deno.env.get('SUPABASE_URL')!          // interno, p. ej. http://api-gw:8000
const PUBLIC_URL  = Deno.env.get('SUPABASE_PUBLIC_URL')!   // https://db.edevcr.com
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const EXPIRES_IN  = 600
const MAX_PATHS   = 200

const cors = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const admin = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors })
  if (req.method !== 'POST')    return json({ error: 'Método no permitido' }, 405)

  let token: unknown, paths: unknown
  try { ({ token, paths } = await req.json()) } catch { return json({ error: 'JSON inválido' }, 400) }
  if (typeof token !== 'string' || !Array.isArray(paths) || paths.length > MAX_PATHS
      || !paths.every(p => typeof p === 'string')) {
    return json({ error: 'Solicitud inválida' }, 400)
  }

  // Rutas permitidas para este alumno (valida el token; vencido → 401).
  const rpc = await fetch(`${API_URL}/rest/v1/rpc/student_file_paths`, {
    method: 'POST',
    headers: { ...admin, 'Content-Profile': 'educlass' },
    body: JSON.stringify({ p_token: token }),
  })
  if (!rpc.ok) {
    const err = await rpc.json().catch(() => ({}))
    if (err?.code === 'PT401') return json({ error: err.message, code: 'PT401' }, 401)
    console.error('student_file_paths', rpc.status, err)
    return json({ error: 'Error del servidor' }, 500)
  }
  const allowed = new Set<string>(await rpc.json() ?? [])
  const wanted  = [...new Set(paths as string[])].filter(p => allowed.has(p))
  if (wanted.length === 0) return json({ urls: {} })

  const sign = await fetch(`${API_URL}/storage/v1/object/sign/materials`, {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ expiresIn: EXPIRES_IN, paths: wanted }),
  })
  if (!sign.ok) {
    console.error('sign', sign.status, await sign.text())
    return json({ error: 'Error del servidor' }, 500)
  }

  const urls: Record<string, string> = {}
  for (const s of await sign.json() as { path: string; signedURL?: string; error?: string }[]) {
    if (s.signedURL) urls[s.path] = `${PUBLIC_URL}/storage/v1${s.signedURL}`
  }
  return json({ urls })
})
