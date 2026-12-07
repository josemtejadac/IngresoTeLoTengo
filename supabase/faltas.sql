-- Faltas: el admin marca el dia que un trabajador no vino (panel admin > Info trabajadores > Faltas).
-- Cada falta descuenta ese dia del sueldo (mensual / 30, semanal / 7; lo calcula la app) y le quita el bono semanal
-- de esa semana. Si se quita la falta, el bono vuelve solo (si la semana cumplio la meta).
-- Ejecutar UNA vez completo en el SQL Editor de Supabase. Es seguro repetirlo.

-- 1) Tabla -------------------------------------------------------------------------------------------------------
create table if not exists public.ingreso_faltas (
  id uuid primary key default gen_random_uuid(),
  worker_id uuid not null references public.ingreso_profiles(id) on delete cascade,
  fecha date not null,
  creado_por uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (worker_id, fecha)
);

alter table public.ingreso_faltas enable row level security;

-- El admin ve y marca todas; cada trabajador ve solo las suyas (para verlas en "Mi sueldo").
drop policy if exists ingreso_faltas_select on public.ingreso_faltas;
create policy ingreso_faltas_select on public.ingreso_faltas
  for select using (public.ingreso_is_admin() or worker_id = auth.uid());
drop policy if exists ingreso_faltas_admin on public.ingreso_faltas;
create policy ingreso_faltas_admin on public.ingreso_faltas
  for all using (public.ingreso_is_admin()) with check (public.ingreso_is_admin());

-- Para que el trabajador vea el descuento al instante.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'ingreso_faltas') then
    alter publication supabase_realtime add table public.ingreso_faltas;
  end if;
end $$;

-- 2) Bono semanal: no se le da a quien falto esa semana --------------------------------------------------------
-- Es la misma funcion de siempre (se ejecuta con cada venta) con una sola condicion nueva: "y no falto esa semana".
create or replace function public.ingreso_aplicar_bono_semana(p_date date)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_week_start date := p_date - ((extract(dow from p_date)::int + 6) % 7);
  v_week_end date := p_date - ((extract(dow from p_date)::int + 6) % 7) + 6;
begin
  if public.ingreso_venta_semana(v_week_start, v_week_end) >= 3000000 then
    insert into public.ingreso_weekly_bonus (worker_id, week_start, week_end, earned, amount)
    select p.id, v_week_start, v_week_end, true, 25000
    from public.ingreso_profiles p
    where p.role = 'worker' and p.weekly_bonus_eligible = true
      and not exists (
        select 1 from public.ingreso_faltas f
        where f.worker_id = p.id and f.fecha between v_week_start and v_week_end
      )
    on conflict (worker_id, week_end)
    do update set earned = true, amount = 25000, updated_at = now();
  end if;
end $function$;

-- 3) Al marcar una falta pierde el bono de esa semana; al quitarla se vuelve a revisar el bono ---------------
create or replace function public.ingreso_falta_bono()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op in ('INSERT', 'UPDATE') then
    update public.ingreso_weekly_bonus
       set earned = false, updated_at = now()
     where worker_id = new.worker_id
       and new.fecha between week_start and week_end;
  end if;
  if tg_op in ('DELETE', 'UPDATE') then
    perform public.ingreso_aplicar_bono_semana(old.fecha);
  end if;
  return null;
end $function$;

drop trigger if exists ingreso_faltas_bono on public.ingreso_faltas;
create trigger ingreso_faltas_bono
  after insert or update or delete on public.ingreso_faltas
  for each row execute function public.ingreso_falta_bono();

-- 4) Verificacion: debe mostrar la tabla vacia y la funcion del bono con la condicion nueva. -----------------
select
  (select count(*) from public.ingreso_faltas) as faltas_marcadas,
  position('ingreso_faltas' in pg_get_functiondef('public.ingreso_aplicar_bono_semana(date)'::regprocedure)) > 0 as bono_respeta_faltas;
