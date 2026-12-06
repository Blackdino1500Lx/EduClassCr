-- ================================================================
-- EduClass · Bucket "materials" privado
-- ================================================================
-- Antes: materials era público; cualquiera con el enlace veía el PDF o
-- la imagen, para siempre. Ahora:
--   * Los enlaces guardados (…/object/public/materials/<ruta>) quedan como
--     identificador; la app los cambia por enlaces firmados de 10 min.
--   * La profe firma con su sesión (política SELECT para es_profe()).
--   * El alumno pide los enlaces a la edge function educlass-files, que
--     usa student_file_paths(token) para entregar solo SUS archivos.
--
-- FASE A (antes del merge, no rompe nada): todo menos el último bloque.
-- FASE B (después del deploy): bucket privado.
-- ================================================================

-- ── FASE A ────────────────────────────────────────────────────────
begin;

-- Ruta dentro del bucket a partir de la URL guardada.
create or replace function educlass._materials_path(p_url text)
returns text
language sql
immutable
as $$
  select nullif(split_part(substring(p_url from '/materials/(.*)$'), '?', 1), '')
$$;

-- Archivos que un alumno puede ver: PDFs/páginas de sus lecciones activas
-- asignadas (o asociadas a sus prácticas) e imágenes de sus prácticas.
create or replace function educlass.student_file_paths(p_token text)
returns text[]
language plpgsql
stable
security definer
set search_path = educlass, pg_temp
as $$
declare
  v_id uuid := educlass._student_from_token(p_token);
begin
  return array(
    with mis_practicas as (
      select * from educlass.practices p
      where p.is_active and v_id = any (p.assigned_to)
    ),
    mis_lecciones as (
      select * from educlass.lessons l
      where (l.is_active and v_id = any (l.assigned_to))
         or l.id in (select lesson_id from mis_practicas where lesson_id is not null)
    )
    select distinct educlass._materials_path(u)
    from (
      select file_url as u from mis_lecciones
      union all select unnest(page_images) from mis_lecciones
      union all select q ->> 'imageUrl' from mis_practicas, jsonb_array_elements(questions) q
    ) x
    where educlass._materials_path(u) is not null
  );
end
$$;

revoke all on function educlass._materials_path(text)     from public, anon, authenticated;
revoke all on function educlass.student_file_paths(text)  from public, anon, authenticated;
grant execute on function educlass.student_file_paths(text) to service_role;

-- La profe puede leer (y por lo tanto firmar) archivos de materials.
drop policy if exists "materials profe select" on storage.objects;
create policy "materials profe select" on storage.objects
  for select to authenticated
  using (bucket_id = 'materials' and educlass.es_profe());

commit;

-- ── FASE B (correr después del deploy del frontend) ──────────────
-- update storage.buckets set public = false where id = 'materials';
