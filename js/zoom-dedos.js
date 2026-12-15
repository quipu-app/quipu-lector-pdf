// Zoom con dos dedos (pellizcar la hoja), para celu y tablet.
// Mientras los dedos se mueven, la hoja se agranda o achica al instante (sin redibujar);
// al soltar, el visor la redibuja nítida con el zoom nuevo y deja entre los dedos
// la misma parte de la hoja que estabas mirando.
(() => {
  const ZOOM_MIN = 0.5;
  const ZOOM_MAX = 2.5;   // el mismo tope que los botones + y −
  let pellizco = null;    // datos del pellizco en curso (null = no hay)

  const distancia = (a, b) => Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
  const centro = (a, b) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });

  function preparar() {
    const area = document.getElementById('pdfScrollArea');
    const hoja = document.getElementById('pageWrapper');
    const capaDibujo = document.getElementById('annotationCanvas');
    if (!area || !hoja) return;

    // Solo con la herramienta Mover: con resaltador, lápiz, etc. los dedos dibujan
    const estaEnMover = () => !capaDibujo || capaDibujo.style.pointerEvents === 'none';

    area.addEventListener('touchstart', (e) => {
      const visor = window.QuipuVisor;
      if (e.touches.length !== 2 || !visor || !visor.state.pdfDoc || !estaEnMover()) return;
      e.preventDefault();   // que el celu no intente desplazar la hoja mientras pellizcás
      const [a, b] = e.touches;
      const c = centro(a, b);
      const r = hoja.getBoundingClientRect();
      pellizco = {
        distanciaInicial: distancia(a, b),
        zoomInicial: visor.state.zoom,
        factor: 1,
        px: (c.x - r.left) / r.width,   // punto de la hoja entre los dedos (de 0 a 1)
        py: (c.y - r.top) / r.height,
        cx: c.x,                        // dónde estaban los dedos en la pantalla
        cy: c.y
      };
      hoja.style.transformOrigin = `${pellizco.px * 100}% ${pellizco.py * 100}%`;
    }, { passive: false });

    area.addEventListener('touchmove', (e) => {
      if (!pellizco || e.touches.length !== 2) return;
      e.preventDefault();
      const [a, b] = e.touches;
      let factor = distancia(a, b) / pellizco.distanciaInicial;
      // No pasarse de los topes de zoom
      factor = Math.min(Math.max(factor, ZOOM_MIN / pellizco.zoomInicial), ZOOM_MAX / pellizco.zoomInicial);
      pellizco.factor = factor;
      hoja.style.transform = `scale(${factor})`;   // vista previa rápida
    }, { passive: false });

    async function terminar(e) {
      if (!pellizco || e.touches.length >= 2) return;
      const datos = pellizco;
      pellizco = null;
      hoja.style.transform = '';
      hoja.style.transformOrigin = '';
      if (Math.abs(datos.factor - 1) < 0.02) return;   // casi no se movió: no redibujar

      await window.QuipuVisor.zoomA(datos.zoomInicial * datos.factor);

      // Correr la hoja para que debajo de los dedos quede el mismo punto de antes
      const r = hoja.getBoundingClientRect();
      area.scrollLeft += (r.left + datos.px * r.width) - datos.cx;
      area.scrollTop += (r.top + datos.py * r.height) - datos.cy;
    }
    area.addEventListener('touchend', terminar);
    area.addEventListener('touchcancel', terminar);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', preparar);
  else preparar();
})();
