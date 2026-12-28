/**
 * Interactive rectangular AOI (Area of Interest) drawer for the 3D MapLibre canvas.
 * Lets researchers drag a box over any slope or draw to query all MPG Ranch datasets.
 */
export function createAoiDrawer(map, { onComplete, onStateChange } = {}) {
  const container = map.getContainer();
  let active = false;
  let dragging = false;
  let startPoint = null;
  let rubberbandEl = null;

  function setDrawingState(nextActive) {
    active = nextActive;
    if (active) {
      container.classList.add('is-drawing-aoi');
      map.dragPan.disable();
      map.doubleClickZoom.disable();
    } else {
      container.classList.remove('is-drawing-aoi');
      map.dragPan.enable();
      map.doubleClickZoom.enable();
      cleanupRubberband();
      dragging = false;
      startPoint = null;
    }
    if (typeof onStateChange === 'function') {
      onStateChange(active);
    }
  }

  function cleanupRubberband() {
    if (rubberbandEl && rubberbandEl.parentNode) {
      rubberbandEl.parentNode.removeChild(rubberbandEl);
    }
    rubberbandEl = null;
  }

  function getRelativePoint(event) {
    const rect = container.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
    };
  }

  function updateRubberband(p1, p2) {
    if (!rubberbandEl) {
      rubberbandEl = document.createElement('div');
      rubberbandEl.className = 'aoi-rubberband';
      container.appendChild(rubberbandEl);
    }
    const left = Math.min(p1.x, p2.x);
    const top = Math.min(p1.y, p2.y);
    const width = Math.abs(p2.x - p1.x);
    const height = Math.abs(p2.y - p1.y);
    rubberbandEl.style.left = `${left}px`;
    rubberbandEl.style.top = `${top}px`;
    rubberbandEl.style.width = `${width}px`;
    rubberbandEl.style.height = `${height}px`;
  }

  function onMouseDown(event) {
    if (!active || event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    startPoint = getRelativePoint(event);
    updateRubberband(startPoint, startPoint);
  }

  function onMouseMove(event) {
    if (!active || !dragging || !startPoint) return;
    event.preventDefault();
    const current = getRelativePoint(event);
    updateRubberband(startPoint, current);
  }

  function onMouseUp(event) {
    if (!active || !dragging || !startPoint) return;
    const endPoint = getRelativePoint(event);
    const dx = Math.abs(endPoint.x - startPoint.x);
    const dy = Math.abs(endPoint.y - startPoint.y);

    const origin = startPoint;
    setDrawingState(false);

    if (dx < 12 || dy < 12) {
      return;
    }

    // Unproject all four corners so pitched 3D views produce an accurate bounding box
    const corners = [
      map.unproject([origin.x, origin.y]),
      map.unproject([endPoint.x, origin.y]),
      map.unproject([endPoint.x, endPoint.y]),
      map.unproject([origin.x, endPoint.y]),
    ].filter((pt) => pt && Number.isFinite(pt.lng) && Number.isFinite(pt.lat));

    if (corners.length < 2) return;

    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;

    for (const c of corners) {
      if (c.lng < west) west = c.lng;
      if (c.lng > east) east = c.lng;
      if (c.lat < south) south = c.lat;
      if (c.lat > north) north = c.lat;
    }

    const bbox = [
      Number(west.toFixed(6)),
      Number(south.toFixed(6)),
      Number(east.toFixed(6)),
      Number(north.toFixed(6)),
    ];

    if (typeof onComplete === 'function') {
      onComplete(bbox);
    }
  }

  function onKeyDown(event) {
    if (event.key === 'Escape' && active) {
      setDrawingState(false);
    }
  }

  const canvas = map.getCanvas();
  canvas.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('keydown', onKeyDown);

  return {
    start() {
      setDrawingState(true);
    },
    cancel() {
      setDrawingState(false);
    },
    toggle() {
      setDrawingState(!active);
    },
    isActive() {
      return active;
    },
    destroy() {
      setDrawingState(false);
      canvas.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('keydown', onKeyDown);
    },
  };
}
