-- Limite diario de consultas a la IA (Gemini) de Te Lo Tengo Market.
--   clientes: BotsitoMarket de la tienda (20 al dia, entre todos los clientes)
--   admin:    BotsitoMarket del admin + analisis de Estadisticas (5 al dia, sumando los dos)
-- El dia se cuenta en hora de Chile y se renueva solo a medianoche.
-- Si este contador no existe o falla, el servidor NO llama a la IA (asi nunca se pasa del limite).

create table if not exists public.ingreso_ia_uso (
  fecha date not null,
  tipo text not null check (tipo in ('clientes', 'admin')),
  usos integer not null default 0,
  primary key (fecha, tipo)
);

-- Solo el servidor (funciones de Supabase) la usa: nadie la puede leer ni cambiar desde la app.
alter table public.ingreso_ia_uso enable row level security;
revoke all on table public.ingreso_ia_uso from anon, authenticated;

-- Usa una consulta del cupo de hoy. Devuelve cuantas quedan despues de usarla, o -1 si ya no quedan.
create or replace function public.ingreso_ia_consumir(p_tipo text, p_max integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fecha date := (now() at time zone 'America/Santiago')::date;
  v_usos integer;
begin
  if p_max is null or p_max <= 0 then
    return -1;
  end if;
  insert into ingreso_ia_uso as u (fecha, tipo, usos)
  values (v_fecha, p_tipo, 1)
  on conflict (fecha, tipo) do update set usos = u.usos + 1
  where u.usos < p_max
  returning u.usos into v_usos;
  if v_usos is null then
    return -1;
  end if;
  return p_max - v_usos;
end;
$$;

-- Devuelve una consulta al cupo de hoy (cuando la IA fallo y no respondio nada).
create or replace function public.ingreso_ia_devolver(p_tipo text)
returns void
language sql
security definer
set search_path = public
as $$
  update ingreso_ia_uso
  set usos = greatest(usos - 1, 0)
  where fecha = (now() at time zone 'America/Santiago')::date and tipo = p_tipo;
$$;

revoke all on function public.ingreso_ia_consumir(text, integer) from public, anon, authenticated;
revoke all on function public.ingreso_ia_devolver(text) from public, anon, authenticated;
grant execute on function public.ingreso_ia_consumir(text, integer) to service_role;
grant execute on function public.ingreso_ia_devolver(text) to service_role;
