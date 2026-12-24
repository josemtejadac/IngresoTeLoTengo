-- Contador anonimo de telefonos que abren la app instalada (el icono en la pantalla de inicio).
-- Cada telefono guarda un numero al azar (sin nombre, telefono ni ningun dato personal) y lo anota
-- una sola vez por dia. Asi se sabe cuantos telefonos usan la app instalada por dia o por mes.
-- Las versiones viejas de la app no lo usan y siguen funcionando igual.

create table if not exists public.ingreso_app_aperturas (
  dispositivo uuid not null,
  dia date not null,
  tipo text not null,      -- 'cliente' o 'personal'
  sistema text not null,   -- 'iphone', 'android' u 'otro'
  creado timestamptz not null default now(),
  primary key (dispositivo, dia)
);

comment on table public.ingreso_app_aperturas is
  'Telefonos que abren la app instalada (anonimo: numero al azar por telefono). Una fila por telefono por dia.';

create index if not exists ingreso_app_aperturas_dia_idx on public.ingreso_app_aperturas (dia);

-- Nadie lee ni escribe la tabla directo: solo a traves de la funcion de abajo.
alter table public.ingreso_app_aperturas enable row level security;
revoke all on table public.ingreso_app_aperturas from anon, authenticated;

create or replace function public.ingreso_registrar_apertura_app(p_dispositivo uuid, p_tipo text, p_sistema text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dia date := (now() at time zone 'America/Santiago')::date;
begin
  if p_dispositivo is null then
    return;
  end if;
  -- Tope por dia, para que nadie pueda llenar la tabla a proposito.
  if (select count(*) from public.ingreso_app_aperturas where dia = v_dia) >= 3000 then
    return;
  end if;
  insert into public.ingreso_app_aperturas (dispositivo, dia, tipo, sistema)
  values (
    p_dispositivo,
    v_dia,
    case when p_tipo = 'personal' then 'personal' else 'cliente' end,
    case when p_sistema in ('iphone', 'android') then p_sistema else 'otro' end
  )
  on conflict (dispositivo, dia) do nothing;
end;
$$;

revoke all on function public.ingreso_registrar_apertura_app(uuid, text, text) from public;
grant execute on function public.ingreso_registrar_apertura_app(uuid, text, text) to anon, authenticated;

-- Para consultar (desde el panel de Supabase):
-- select dia, tipo, sistema, count(*) as telefonos from public.ingreso_app_aperturas
--   where dia > current_date - 30 group by 1, 2, 3 order by 1 desc;
-- select tipo, sistema, count(distinct dispositivo) as telefonos_ultimo_mes from public.ingreso_app_aperturas
--   where dia > current_date - 30 group by 1, 2;
