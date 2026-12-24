import { ENLACE_PORTADA_PERSONAL, esAppInstalada } from '../lib/inicioApp'

/** Pie de pagina fijo al final de cada pantalla, con el nombre del desarrollador resaltado. */
export function MarcaAgua() {
  // En la app instalada de un cliente la tienda es la primera pantalla: este enlace lleva al personal a la portada
  // ("Ingreso trabajadores"). En el navegador no hace falta y no aparece.
  const enlacePersonal = window.location.pathname.startsWith('/tienda') && esAppInstalada()
  return (
    <p className="marca-agua">
      Página Realizada por{' '}
      <a className="marca-agua-nombre" href="https://spotgo.cl" target="_blank" rel="noopener noreferrer">
        SpotGo Tecnología Spa
      </a>
      {enlacePersonal && (
        <>
          {' · '}
          <a className="marca-agua-personal" href={ENLACE_PORTADA_PERSONAL}>
            Trabajadores
          </a>
        </>
      )}
    </p>
  )
}
