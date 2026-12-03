-- =====================================================================
-- MIGRACIÓN 05 · Ciclo escolar, calendario de fechas de clase, notas y nuevos planteles
--
-- Ejecutar DESPUÉS de 04. No borra datos y se puede repetir.
-- Supabase > SQL Editor > New query > pegar todo > Run.
--
--  · clases.ciclo_escolar (texto libre) y filtro por ciclo en Asistencias.
--  · Calendario: Control escolar habilita las FECHAS en que hay clase. Una clase con calendario
--    solo se programa en esas fechas y se considera terminada después de su última fecha.
--    Las clases anteriores (sin calendario) siguen funcionando cada semana como hasta ahora.
--  · Notas: solo Control escolar. Una nota con fecha indica que ese día NO habrá clase:
--    no cuenta como falta ni aparece en Apertura.
--  · Control escolar puede dar de alta y editar clases.
--  · Planteles: se renombran Veracruz y Manzanillo (los de Ciudad de México y Toluca se asignan a mano).
-- =====================================================================

alter table public.clases add column if not exists ciclo_escolar text;

-- ---------- Planteles (nombres nuevos) ----------
update public.clases set plantel = 'CUEJ - Veracruz'   where plantel = 'Veracruz';
update public.clases set plantel = 'CUEJ - Manzanillo' where plantel = 'Manzanillo';
alter table public.clases alter column plantel drop default;

-- ---------- Calendario de fechas de clase ----------
create table if not exists public.clase_fechas (
  clase_id   uuid not null references public.clases(id) on delete cascade,
  fecha      date not null,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles(id),
  primary key (clase_id, fecha)
);
create index if not exists clase_fechas_fecha_idx on public.clase_fechas (fecha);

create table if not exists public.clase_notas (
  id                bigint generated always as identity primary key,
  clase_id          uuid not null references public.clases(id) on delete cascade,
  fecha             date,                       -- null = nota general; con fecha = ese día no hay clase
  nota              text not null check (length(trim(nota)) between 5 and 500),
  created_by        uuid references public.profiles(id),
  created_by_nombre text,
  created_at        timestamptz not null default now()
);
create unique index if not exists clase_notas_fecha_unica on public.clase_notas (clase_id, fecha) where fecha is not null;

alter table public.clase_fechas enable row level security;
alter table public.clase_notas  enable row level security;

drop policy if exists clase_fechas_select on public.clase_fechas;
create policy clase_fechas_select on public.clase_fechas for select to authenticated
  using (public.es_staff() or exists (select 1 from public.clases c where c.id = clase_id and c.profesor_id = auth.uid()));
drop policy if exists clase_notas_select on public.clase_notas;
create policy clase_notas_select on public.clase_notas for select to authenticated
  using (public.es_staff());

revoke all on public.clase_fechas, public.clase_notas from anon, authenticated;
grant select on public.clase_fechas, public.clase_notas to authenticated;
grant all on public.clase_fechas, public.clase_notas to service_role;

-- ¿La clase está programada ese día? (calendario si existe; si no, el día de la semana de siempre)
create or replace function public.clase_programada(p_clase uuid, p_fecha date)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.clases c
     where c.id = p_clase and c.activo
       and case
             when exists (select 1 from public.clase_fechas f where f.clase_id = c.id) then
               exists (select 1 from public.clase_fechas f
                        where f.clase_id = c.id and f.fecha = p_fecha
                          and (f.created_at at time zone 'America/Mexico_City')::date <= p_fecha)
             else
               c.dia_semana = extract(isodow from p_fecha)::int
               and (c.created_at at time zone 'America/Mexico_City')::date <= p_fecha
           end
       and not exists (select 1 from public.clase_notas n where n.clase_id = c.id and n.fecha = p_fecha)
  )
$$;
revoke all on function public.clase_programada(uuid, date) from public, anon;
grant execute on function public.clase_programada(uuid, date) to authenticated, service_role;

-- ---------- Alta / edición de clases (con su calendario, en una sola operación) ----------
create or replace function public.clase_guardar(p_id uuid, p jsonb, p_fechas date[])
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id    uuid;
  v_rol   text := public.mi_rol();
  v_f     date[];
  v_add   int := 0;
  v_del   int := 0;
  v_ini   date; v_fin date;
  v_mat   text; v_grp text;
begin
  if v_rol is null or v_rol not in ('super_admin', 'admin', 'control_escolar') then
    raise exception 'Sin permiso para administrar clases';
  end if;
  if not exists (select 1 from public.profiles where id = (p->>'profesor_id')::uuid and role = 'profesor') then
    raise exception 'Selecciona un profesor';
  end if;
  if length(trim(coalesce(p->>'materia', ''))) = 0 or length(trim(coalesce(p->>'grupo', ''))) = 0 then
    raise exception 'Materia y grupo son obligatorios';
  end if;
  if length(trim(coalesce(p->>'ciclo_escolar', ''))) = 0 then
    raise exception 'El ciclo escolar es obligatorio';
  end if;
  if length(trim(coalesce(p->>'plantel', ''))) = 0 then
    raise exception 'Selecciona el plantel';
  end if;

  select coalesce(array_agg(distinct d order by d), '{}') into v_f from unnest(coalesce(p_fechas, '{}')) d;
  if cardinality(v_f) > 400 then raise exception 'Demasiadas fechas (máximo 400)'; end if;

  if p_id is null then
    if cardinality(v_f) = 0 then raise exception 'Selecciona al menos una fecha de clase en el calendario'; end if;
    insert into public.clases (profesor_id, materia, grupo, plantel, dia_semana, hora_inicio, hora_fin, modalidad, ciclo_escolar)
    values ((p->>'profesor_id')::uuid, trim(p->>'materia'), trim(p->>'grupo'), trim(p->>'plantel'),
            (p->>'dia_semana')::smallint, (p->>'hora_inicio')::time, (p->>'hora_fin')::time,
            p->>'modalidad', trim(p->>'ciclo_escolar'))
    returning id into v_id;
  else
    v_id := p_id;
    perform 1 from public.clases where id = v_id for update;
    if not found then raise exception 'Clase no encontrada'; end if;
    if cardinality(v_f) = 0 and exists (select 1 from public.clase_fechas where clase_id = v_id) then
      raise exception 'Deja al menos una fecha de clase en el calendario';
    end if;
    update public.clases set
      profesor_id = (p->>'profesor_id')::uuid, materia = trim(p->>'materia'), grupo = trim(p->>'grupo'),
      plantel = trim(p->>'plantel'), dia_semana = (p->>'dia_semana')::smallint,
      hora_inicio = (p->>'hora_inicio')::time, hora_fin = (p->>'hora_fin')::time,
      modalidad = p->>'modalidad', ciclo_escolar = trim(p->>'ciclo_escolar')
    where id = v_id;
  end if;

  if cardinality(v_f) > 0 then
    -- No se pueden quitar fechas que ya tienen asistencia registrada
    delete from public.clase_fechas f
     where f.clase_id = v_id and not (f.fecha = any (v_f))
       and not exists (select 1 from public.asistencias a where a.clase_id = v_id and a.fecha = f.fecha and not a.es_reposicion);
    get diagnostics v_del = row_count;
    insert into public.clase_fechas (clase_id, fecha, created_by)
    select v_id, d, auth.uid() from unnest(v_f) d on conflict do nothing;
    get diagnostics v_add = row_count;

    if v_add > 0 or v_del > 0 then
      select min(fecha), max(fecha) into v_ini, v_fin from public.clase_fechas where clase_id = v_id;
      select materia, grupo into v_mat, v_grp from public.clases where id = v_id;
      perform public.log_bitacora(auth.uid(), 'clase.fechas', 'clase', v_id::text,
        format('Actualizó el calendario de la clase %s (%s): +%s / -%s fechas; ahora del %s al %s',
               v_mat, v_grp, v_add, v_del, to_char(v_ini, 'DD/MM/YYYY'), to_char(v_fin, 'DD/MM/YYYY')),
        jsonb_build_object('agregadas', v_add, 'quitadas', v_del, 'inicio', v_ini, 'fin', v_fin));
    end if;
  end if;
  return v_id;
end $$;
revoke execute on function public.clase_guardar(uuid, jsonb, date[]) from public, anon;
grant  execute on function public.clase_guardar(uuid, jsonb, date[]) to authenticated;

-- ---------- Notas (solo Control escolar escribe; todo el personal lee) ----------
create or replace function public.clase_nota_agregar(p_clase uuid, p_fecha date, p_nota text)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_nombre text; v_mat text; v_grp text;
begin
  if public.mi_rol() is distinct from 'control_escolar' then
    raise exception 'Solo Control escolar puede agregar notas';
  end if;
  if p_nota is null or length(trim(p_nota)) < 5 then raise exception 'Escribe la nota (mínimo 5 caracteres)'; end if;
  if length(trim(p_nota)) > 500 then raise exception 'La nota es demasiado larga (máximo 500 caracteres)'; end if;
  select materia, grupo into v_mat, v_grp from public.clases where id = p_clase;
  if not found then raise exception 'Clase no encontrada'; end if;
  if p_fecha is not null then
    if exists (select 1 from public.clase_notas where clase_id = p_clase and fecha = p_fecha) then
      raise exception 'Ya hay una nota para esa fecha';
    end if;
    if not public.clase_programada(p_clase, p_fecha) then
      raise exception 'Esa fecha no es una fecha de clase';
    end if;
  end if;
  select full_name into v_nombre from public.profiles where id = auth.uid();
  insert into public.clase_notas (clase_id, fecha, nota, created_by, created_by_nombre)
  values (p_clase, p_fecha, trim(p_nota), auth.uid(), v_nombre) returning id into v_id;
  perform public.log_bitacora(auth.uid(), 'clase.nota', 'clase', p_clase::text,
    format('Nota en la clase %s (%s)%s: %s', v_mat, v_grp,
           case when p_fecha is null then '' else ' — sin clase el ' || to_char(p_fecha, 'DD/MM/YYYY') end, trim(p_nota)),
    jsonb_build_object('fecha', p_fecha));
  return v_id;
end $$;

create or replace function public.clase_nota_eliminar(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare v record; v_mat text; v_grp text;
begin
  if public.mi_rol() is distinct from 'control_escolar' then
    raise exception 'Solo Control escolar puede eliminar notas';
  end if;
  delete from public.clase_notas where id = p_id returning * into v;
  if not found then raise exception 'Nota no encontrada'; end if;
  select materia, grupo into v_mat, v_grp from public.clases where id = v.clase_id;
  perform public.log_bitacora(auth.uid(), 'clase.nota_eliminar', 'clase', v.clase_id::text,
    format('Eliminó una nota de la clase %s (%s)%s: %s', v_mat, v_grp,
           case when v.fecha is null then '' else ' (fecha ' || to_char(v.fecha, 'DD/MM/YYYY') || ')' end, v.nota),
    jsonb_build_object('fecha', v.fecha));
end $$;
revoke execute on function public.clase_nota_agregar(uuid, date, text) from public, anon;
revoke execute on function public.clase_nota_eliminar(bigint)          from public, anon;
grant  execute on function public.clase_nota_agregar(uuid, date, text) to authenticated;
grant  execute on function public.clase_nota_eliminar(bigint)          to authenticated;

-- ---------- Clases de hoy (profesor y dashboard) según calendario ----------
create or replace function public.mis_clases_hoy()
returns setof public.clases language sql stable security definer set search_path = public as $$
  select c.* from public.clases c
   where c.profesor_id = auth.uid() and c.activo
     and public.clase_programada(c.id, (now() at time zone 'America/Mexico_City')::date)
   order by c.hora_inicio
$$;
create or replace function public.clases_hoy_conteo()
returns int language plpgsql stable security definer set search_path = public as $$
begin
  if not public.es_staff() then raise exception 'Sin permiso'; end if;
  return (select count(*)::int from public.clases c
           where c.activo and public.clase_programada(c.id, (now() at time zone 'America/Mexico_City')::date));
end $$;
revoke execute on function public.mis_clases_hoy()    from public, anon;
revoke execute on function public.clases_hoy_conteo() from public, anon;
grant  execute on function public.mis_clases_hoy()    to authenticated;
grant  execute on function public.clases_hoy_conteo() to authenticated;

-- ---------- Funciones que usaban el día de la semana: ahora respetan el calendario y las notas ----------

create or replace function public._abrir_clase(p_clase_id uuid, p_actor uuid, p_metodo text, p_repo_de date default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_clase   public.clases%rowtype;
  v_local   timestamp := (now() at time zone 'America/Mexico_City');
  v_id      uuid;
  v_retardo int := 0;
  v_prof    text;
begin
  select * into v_clase from public.clases where id = p_clase_id and activo;
  if not found then raise exception 'Clase no encontrada o inactiva'; end if;

  if p_repo_de is null then
    if not public.clase_programada(p_clase_id, v_local::date) then
      raise exception 'Esta clase no está programada para hoy';
    end if;
    if v_local::time < (v_clase.hora_inicio - interval '30 minutes') then
      raise exception 'Aún no se puede abrir (se habilita 30 min antes del inicio)';
    end if;
    if v_local::time >= v_clase.hora_fin then
      raise exception 'La clase ya terminó';
    end if;
    v_retardo := greatest(0, floor(extract(epoch from (v_local::time - v_clase.hora_inicio)) / 60))::int;
  else
    -- Reposición: debe corresponder a una falta real y reciente
    if not public.clase_programada(p_clase_id, p_repo_de) then
      raise exception 'La fecha indicada no es una fecha de clase (o tiene una nota de que no hubo clase)';
    end if;
    if p_repo_de > v_local::date or (p_repo_de = v_local::date and v_local::time < v_clase.hora_fin) then
      raise exception 'Esa clase aún no se considera falta';
    end if;
    if p_repo_de < v_local::date - public.reposicion_dias_max() then
      raise exception 'Ya pasó el plazo para reponer esa falta (% días)', public.reposicion_dias_max();
    end if;
    if (v_clase.created_at at time zone 'America/Mexico_City')::date > p_repo_de then
      raise exception 'La clase todavía no existía en esa fecha';
    end if;
    if exists (select 1 from public.asistencias where clase_id = p_clase_id and fecha = p_repo_de and not es_reposicion) then
      raise exception 'Esa fecha sí tiene registro de asistencia: no es falta';
    end if;
    if exists (select 1 from public.asistencias where clase_id = p_clase_id and es_reposicion and reposicion_de = p_repo_de) then
      raise exception 'Esa falta ya fue repuesta';
    end if;
  end if;

  insert into public.asistencias
    (clase_id, profesor_id, fecha, entrada, retardo_min, prog_inicio, prog_fin, modalidad, abierta_por,
     es_reposicion, reposicion_de)
  values
    (v_clase.id, v_clase.profesor_id, v_local::date, now(), v_retardo,
     v_clase.hora_inicio, v_clase.hora_fin, v_clase.modalidad, p_actor,
     p_repo_de is not null, p_repo_de)
  returning id into v_id;

  select full_name into v_prof from public.profiles where id = v_clase.profesor_id;
  if p_repo_de is null then
    perform public.log_bitacora(p_actor, 'clase.abrir', 'asistencia', v_id::text,
      format('Abrió la clase %s (%s) de %s [%s]', v_clase.materia, v_clase.grupo, coalesce(v_prof, '—'), p_metodo),
      jsonb_build_object('clase_id', v_clase.id, 'profesor_id', v_clase.profesor_id,
                         'metodo', p_metodo, 'retardo_min', v_retardo));
  else
    perform public.log_bitacora(p_actor, 'clase.reposicion', 'asistencia', v_id::text,
      format('Abrió una REPOSICIÓN de la clase %s (%s) de %s, por la falta del %s [%s]',
             v_clase.materia, v_clase.grupo, coalesce(v_prof, '—'), to_char(p_repo_de, 'DD/MM/YYYY'), p_metodo),
      jsonb_build_object('clase_id', v_clase.id, 'profesor_id', v_clase.profesor_id,
                         'metodo', p_metodo, 'falta', p_repo_de));
  end if;
  return v_id;
exception when unique_violation then
  if p_repo_de is null then raise exception 'Esta clase ya fue abierta hoy';
  else raise exception 'Esta reposición ya fue abierta'; end if;
end $$;

create or replace function public._faltas(p_desde date, p_hasta date)
returns table (
  fecha date, clase_id uuid, profesor_id uuid, profesor_nombre text, materia text, grupo text,
  plantel text, modalidad text, hora_inicio time, hora_fin time, repuesta_fecha date
)
language plpgsql stable security definer set search_path = public as $$
declare v_local timestamp := (now() at time zone 'America/Mexico_City');
begin
  return query
  select d::date, c.id, c.profesor_id, p.full_name, c.materia, c.grupo, c.plantel, c.modalidad,
         c.hora_inicio, c.hora_fin,
         (select r.fecha from public.asistencias r
           where r.clase_id = c.id and r.es_reposicion and r.reposicion_de = d::date limit 1)
    from generate_series(p_desde::timestamp, p_hasta::timestamp, interval '1 day') d
    join public.clases   c on c.activo and public.clase_programada(c.id, d::date)
    join public.profiles p on p.id = c.profesor_id
    left join public.asistencias a on a.clase_id = c.id and a.fecha = d::date and not a.es_reposicion
   where a.id is null
     and (d::date < v_local::date or (d::date = v_local::date and c.hora_fin <= v_local::time))
   order by 1, 5;
end $$;

create or replace function public.apertura_del_dia()
returns table (
  clase_id uuid, materia text, grupo text, plantel text, modalidad text,
  hora_inicio time, hora_fin time, profesor_id uuid, profesor_nombre text,
  asistencia_id uuid, entrada timestamptz, salida timestamptz, retardo_min int, ahora time,
  es_reposicion boolean, reposicion_de date
)
language plpgsql stable security definer set search_path = public as $$
declare v_local timestamp := (now() at time zone 'America/Mexico_City');
begin
  if public.mi_rol() is null or public.mi_rol() not in ('super_admin','admin','apertura') then
    raise exception 'Sin permiso';
  end if;
  return query
  select * from (
    select c.id, c.materia, c.grupo, c.plantel, c.modalidad,
           c.hora_inicio, c.hora_fin, c.profesor_id, p.full_name,
           a.id as aid, a.entrada, a.salida, a.retardo_min, v_local::time as ahora,
           false as es_reposicion, null::date as reposicion_de
      from public.clases c
      join public.profiles p on p.id = c.profesor_id and p.active
      left join public.asistencias a on a.clase_id = c.id and a.fecha = v_local::date and not a.es_reposicion
     where c.activo and public.clase_programada(c.id, v_local::date)
    union all
    select c.id, c.materia, c.grupo, c.plantel, c.modalidad,
           c.hora_inicio, c.hora_fin, c.profesor_id, p.full_name,
           a.id, a.entrada, a.salida, a.retardo_min, v_local::time,
           true, a.reposicion_de
      from public.asistencias a
      join public.clases c on c.id = a.clase_id
      join public.profiles p on p.id = a.profesor_id
     where a.fecha = v_local::date and a.es_reposicion
  ) x
  order by x.hora_inicio, x.full_name;
end $$;

-- Vista de asistencias con ciclo escolar (para el filtro)
drop view if exists public.asistencias_detalle;
create view public.asistencias_detalle with (security_invoker = true) as
select
  a.id, a.fecha, a.profesor_id,
  p.full_name  as profesor_nombre,
  p.hourly_rate,
  c.materia, c.grupo, c.plantel,
  coalesce(a.prog_inicio, c.hora_inicio) as hora_inicio,
  coalesce(a.prog_fin,    c.hora_fin)    as hora_fin,
  a.entrada, a.salida, a.retardo_min, a.foto_entrada, a.foto_salida,
  (extract(epoch from (coalesce(a.prog_fin, c.hora_fin) - coalesce(a.prog_inicio, c.hora_inicio))) / 60)::int
      as minutos_programados,
  case when a.salida is not null
       then floor(extract(epoch from (a.salida - a.entrada)) / 60)::int end as minutos_trabajados,
  public.minutos_pagables(a.entrada, a.salida, a.retardo_min,
        coalesce(a.prog_inicio, c.hora_inicio), coalesce(a.prog_fin, c.hora_fin)) as minutos_pagables,
  coalesce(a.modalidad, c.modalidad) as modalidad,
  ab.full_name as abierta_por_nombre,
  ce.full_name as cerrada_por_nombre,
  a.es_reposicion, a.reposicion_de,
  public.descuento_retardo(a.retardo_min) as descuento_min,
  c.ciclo_escolar
from public.asistencias a
join public.clases   c  on c.id  = a.clase_id
join public.profiles p  on p.id  = a.profesor_id
left join public.profiles ab on ab.id = a.abierta_por
left join public.profiles ce on ce.id = a.cerrada_por;
grant select on public.asistencias_detalle to authenticated;
