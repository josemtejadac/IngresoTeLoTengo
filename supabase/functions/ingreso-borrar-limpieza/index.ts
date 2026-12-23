import { createClient } from "jsr:@supabase/supabase-js@2";

// Borra los reportes de limpieza (y todas sus fotos) con mas de 15 dias, para no acumular fotos ni ocupar espacio.
// Se ejecuta todos los dias (pg_cron "ingreso_borrar_limpieza", 06:10 hora de Chile): asi siempre quedan solo
// las ultimas 2 semanas y cada dia se va borrando lo que paso de 15 dias.
const DIAS_QUE_SE_GUARDAN = 15;

Deno.serve(async () => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const limite = new Date(Date.now() - DIAS_QUE_SE_GUARDAN * 24 * 60 * 60 * 1000).toISOString();

  const { data: viejos, error } = await admin
    .from("ingreso_reportes_limpieza")
    .select("id, foto_path, foto_paths")
    .lt("created_at", limite);
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  if (!viejos || viejos.length === 0) return new Response(JSON.stringify({ borrados: 0 }));

  const todasLasFotos = viejos.flatMap((r: { foto_path: string; foto_paths: string[] | null }) => {
    const paths = r.foto_paths && r.foto_paths.length > 0 ? r.foto_paths : [r.foto_path];
    return paths.filter(Boolean);
  });

  // Primero las fotos y despues los reportes: si algo falla, el reporte queda y se reintenta al dia siguiente.
  if (todasLasFotos.length > 0) {
    const { error: rmError } = await admin.storage.from("ingreso-limpieza").remove(todasLasFotos);
    if (rmError) return new Response(JSON.stringify({ error: rmError.message }), { status: 500 });
  }

  const { error: delError } = await admin
    .from("ingreso_reportes_limpieza")
    .delete()
    .in("id", viejos.map((r: { id: string }) => r.id));
  if (delError) return new Response(JSON.stringify({ error: delError.message }), { status: 500 });

  return new Response(JSON.stringify({ borrados: viejos.length, fotos_borradas: todasLasFotos.length }));
});
