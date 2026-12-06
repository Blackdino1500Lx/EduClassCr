-- ================================================================
-- EduClass · Login de alumnos y calificación en el servidor
-- ================================================================
-- Antes: el navegador leía students/practices/submissions con la anon
-- key (PINs y respuestas correctas visibles) y mandaba la nota ya
-- calculada. Ahora:
--   * anon no tiene acceso directo a ninguna tabla de educlass.
--   * El alumno entra con student_login(pin) y recibe un token (12 h).
--   * student_home(token) devuelve sus prácticas SIN correctOption.
--   * submit_practice(...) valida, califica y guarda en el servidor.
--   * 10 PIN incorrectos en 15 min desde una IP la bloquean 15 min.
-- La profe (app_metadata.role = 'profe') sigue igual vía es_profe().
--
-- Correr como supabase_admin (o postgres) en una sola transacción.
-- ================================================================

begin;

-- ── Tablas internas (sin acceso desde la API) ────────────────────
create table if not exists educlass.student_sessions (
  token      text primary key,
  student_id uuid not null references educlass.students(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '12 hours'
);
create index if not exists student_sessions_expires_idx on educlass.student_sessions (expires_at);

create table if not exists educlass.login_attempts (
  id           bigserial primary key,
  ip           text not null,
  attempted_at timestamptz not null default now()
);
create index if not exists login_attempts_ip_idx on educlass.login_attempts (ip, attempted_at);

alter table educlass.student_sessions enable row level security;
alter table educlass.login_attempts   enable row level security;
revoke all on educlass.student_sessions, educlass.login_attempts from anon, authenticated;
revoke all on sequence educlass.login_attempts_id_seq from anon, authenticated;

-- ── Helpers ───────────────────────────────────────────────────────
-- IP del cliente. Todo el tráfico entra por el túnel de Cloudflare
-- (envoy solo escucha en 127.0.0.1), que siempre fija cf-connecting-ip.
create or replace function educlass._client_ip()
returns text
language sql
stable
set search_path = educlass, pg_temp
as $$
  select coalesce(
    nullif(current_setting('request.headers', true), '')::json ->> 'cf-connecting-ip',
    split_part(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ',', 1),
    'unknown'
  )
$$;

-- Devuelve el alumno del token o falla con HTTP 401 (SQLSTATE PT401).
create or replace function educlass._student_from_token(p_token text)
returns uuid
language plpgsql
stable
security definer
set search_path = educlass, pg_temp
as $$
declare
  v_id uuid;
begin
  select student_id into v_id
  from educlass.student_sessions
  where token = p_token and expires_at > now();
  if v_id is null then
    raise exception 'Tu sesión venció. Volvé a ingresar tu PIN.' using errcode = 'PT401';
  end if;
  return v_id;
end
$$;

-- ── student_login ─────────────────────────────────────────────────
create or replace function educlass.student_login(p_pin text)
returns json
language plpgsql
security definer
set search_path = educlass, pg_temp
as $$
declare
  v_ip    text := educlass._client_ip();
  v_fails int;
  v_s     educlass.students;
  v_token text;
begin
  delete from educlass.login_attempts where attempted_at < now() - interval '1 day';

  select count(*) into v_fails
  from educlass.login_attempts
  where ip = v_ip and attempted_at > now() - interval '15 minutes';
  if v_fails >= 10 then
    raise exception 'Demasiados intentos. Esperá 15 minutos.' using errcode = 'PT429';
  end if;

  select * into v_s from educlass.students where pin = p_pin;
  if not found then
    insert into educlass.login_attempts (ip) values (v_ip);
    return null;
  end if;

  delete from educlass.student_sessions where expires_at < now();
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into educlass.student_sessions (token, student_id) values (v_token, v_s.id);

  return json_build_object(
    'token', v_token,
    'student', json_build_object(
      'id', v_s.id, 'firstName', v_s.first_name, 'lastName', v_s.last_name,
      'grade', v_s.grade, 'level', v_s.level, 'createdAt', v_s.created_at
    )
  );
end
$$;

-- ── student_home ──────────────────────────────────────────────────
-- Prácticas activas asignadas (sin correctOption), lecciones activas
-- asignadas + las lecciones asociadas a esas prácticas, y las prácticas
-- ya entregadas.
create or replace function educlass.student_home(p_token text)
returns json
language plpgsql
stable
security definer
set search_path = educlass, pg_temp
as $$
declare
  v_id uuid := educlass._student_from_token(p_token);
begin
  return json_build_object(
    'practices', coalesce((
      select json_agg(json_build_object(
        'id', p.id, 'title', p.title, 'subject', p.subject,
        'description', coalesce(p.description, ''),
        'questions', coalesce((
          select jsonb_agg(q - 'correctOption' order by ord)
          from jsonb_array_elements(p.questions) with ordinality as e(q, ord)
        ), '[]'::jsonb),
        'dueDate', p.due_date, 'createdAt', p.created_at,
        'isActive', p.is_active, 'lessonId', p.lesson_id
      ) order by p.created_at desc)
      from educlass.practices p
      where p.is_active and v_id = any (p.assigned_to)
    ), '[]'::json),

    'lessons', coalesce((
      select json_agg(json_build_object(
        'id', l.id, 'title', l.title, 'subject', l.subject, 'content', l.content,
        'fileUrl', l.file_url, 'fileName', l.file_name, 'youtubeUrl', l.youtube_url,
        'pageImages', l.page_images, 'isActive', l.is_active, 'createdAt', l.created_at
      ) order by l.created_at desc)
      from educlass.lessons l
      where (l.is_active and v_id = any (l.assigned_to))
         or l.id in (select p.lesson_id from educlass.practices p
                     where p.is_active and v_id = any (p.assigned_to) and p.lesson_id is not null)
    ), '[]'::json),

    'doneIds', coalesce((
      select json_agg(s.practice_id) from educlass.submissions s where s.student_id = v_id
    ), '[]'::json)
  );
end
$$;

-- ── submit_practice ───────────────────────────────────────────────
-- p_answers: [{ questionId, value, text?, canvasImage? }]
create or replace function educlass.submit_practice(
  p_token       text,
  p_practice_id uuid,
  p_answers     jsonb,
  p_flags       text[] default '{}'
)
returns json
language plpgsql
security definer
set search_path = educlass, pg_temp
as $$
declare
  v_id       uuid := educlass._student_from_token(p_token);
  v_p        educlass.practices;
  v_q        jsonb;
  v_a        jsonb;
  v_val      jsonb;
  v_opt      int;
  v_answers  jsonb := '[]'::jsonb;
  v_score    int := 0;
  v_has_open boolean := false;
  v_has_sb   boolean := false;
  v_flags    text[];
  v_row      educlass.submissions;
begin
  select * into v_p from educlass.practices
  where id = p_practice_id and is_active and v_id = any (assigned_to);
  if not found then
    raise exception 'Esta práctica no está disponible.' using errcode = 'PT404';
  end if;

  if exists (select 1 from educlass.submissions where practice_id = v_p.id and student_id = v_id) then
    raise exception 'Ya entregaste esta práctica.' using errcode = 'PT409';
  end if;

  if jsonb_typeof(p_answers) is distinct from 'array' then
    raise exception 'Respuestas inválidas.' using errcode = 'PT400';
  end if;

  for v_q in select q from jsonb_array_elements(v_p.questions) as e(q) loop
    select a into v_a from jsonb_array_elements(p_answers) as e(a)
    where a ->> 'questionId' = v_q ->> 'id' limit 1;

    if coalesce((v_q ->> 'hasSandbox')::boolean, false) then v_has_sb := true; end if;

    if v_q ->> 'type' = 'multiple' then
      v_opt := case when jsonb_typeof(v_a -> 'value') = 'number' then (v_a ->> 'value')::numeric::int end;
      if v_opt is null or v_opt < 0 or v_opt >= jsonb_array_length(coalesce(v_q -> 'options', '[]'::jsonb)) then
        raise exception 'Faltan preguntas por responder.' using errcode = 'PT400';
      end if;
      v_val := to_jsonb(v_opt);
      if v_opt = (v_q ->> 'correctOption')::int then
        v_score := v_score + coalesce((v_q ->> 'points')::numeric::int, 0);
      end if;
    else
      v_has_open := true;
      v_val := to_jsonb(left(coalesce(v_a ->> 'value', ''), 20000));
    end if;

    v_answers := v_answers || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'questionId',  v_q ->> 'id',
      'value',       v_val,
      'text',        nullif(left(coalesce(v_a ->> 'text', ''), 20000), ''),
      'canvasImage', case when v_a ->> 'canvasImage' like 'data:image/png;base64,%'
                          then v_a ->> 'canvasImage' end
    )));
  end loop;

  select coalesce(array_agg(distinct f), '{}') into v_flags
  from unnest(coalesce(p_flags, '{}')) f
  where f in ('paste_blocked', 'paste_detected');

  insert into educlass.submissions (practice_id, student_id, answers, score, reviewed, anti_cheat_flags)
  values (
    v_p.id, v_id, v_answers,
    case when v_has_open then null else v_score end,
    not v_has_open and not v_has_sb,
    v_flags
  )
  returning * into v_row;

  return json_build_object('ok', true, 'submittedAt', v_row.submitted_at);
end
$$;

-- ── Permisos ──────────────────────────────────────────────────────
revoke all on function educlass._client_ip()                from public, anon, authenticated;
revoke all on function educlass._student_from_token(text)   from public, anon, authenticated;
revoke all on function educlass.student_login(text)         from public;
revoke all on function educlass.student_home(text)          from public;
revoke all on function educlass.submit_practice(text, uuid, jsonb, text[]) from public;
grant execute on function educlass.student_login(text)      to anon, authenticated;
grant execute on function educlass.student_home(text)       to anon, authenticated;
grant execute on function educlass.submit_practice(text, uuid, jsonb, text[]) to anon, authenticated;

-- anon ya no toca las tablas directamente
drop policy if exists "Anon read lessons"         on educlass.lessons;
drop policy if exists "Anon read practices"       on educlass.practices;
drop policy if exists "Anon read question_images" on educlass.question_images;
drop policy if exists "Anon read students"        on educlass.students;
drop policy if exists "Anon read submissions"     on educlass.submissions;
drop policy if exists "Anon insert submissions"   on educlass.submissions;

revoke all on educlass.lessons, educlass.practices, educlass.question_images,
              educlass.students, educlass.submissions from anon;

-- authenticated: solo lo que usa la profe (RLS sigue filtrando por es_profe)
revoke truncate, trigger, references on educlass.lessons, educlass.practices,
       educlass.question_images, educlass.students, educlass.submissions from authenticated;

commit;
