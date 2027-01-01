import './explore.css';
import { createExploreScene } from './scene.js';

function readOptions() {
  const params = new URLSearchParams(window.location.search);
  return {
    chunkCount: params.get('chunks') || undefined,
    segments: params.get('segs') || undefined,
    treeCount: params.get('trees') || undefined,
  };
}

export function createExploreView(root) {
  let session = null;
  let canvas = null;
  let statusEl = null;
  let hudTimer = 0;

  function ensureDom() {
    if (canvas) return;
    root.innerHTML = `
      <canvas class="explore-canvas" id="explore-canvas" tabindex="0" aria-label="Explore view"></canvas>
      <div class="explore-hud">
        <button type="button" class="pill-btn" id="explore-back">Map</button>
        <button type="button" class="pill-btn" id="explore-mode">Fly</button>
        <button type="button" class="pill-btn" id="explore-layers">Trees</button>
        <div class="explore-status" id="explore-status">Loading terrain…</div>
      </div>
      <div class="explore-help">WASD move · mouse look · F fly/walk · Space/Q climb · Shift speed · L trees · controller supported</div>
      <div class="explore-stick" aria-hidden="true"></div>
    `;
    canvas = root.querySelector('#explore-canvas');
    statusEl = root.querySelector('#explore-status');
    root.querySelector('#explore-back').addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('mirror-world-close-explore'));
    });
    root.querySelector('#explore-mode').addEventListener('click', () => {
      session?.toggleMode();
    });
    root.querySelector('#explore-layers').addEventListener('click', () => {
      session?.toggleLayers();
    });
  }

  async function open() {
    ensureDom();
    root.hidden = false;
    root.classList.remove('is-hidden');
    if (session) return session;
    statusEl.textContent = 'Loading terrain…';
    session = await createExploreScene(canvas, readOptions());
    canvas = session.canvas || canvas;
    canvas.id = 'explore-canvas';
    canvas.classList.add('explore-canvas');
    const refresh = () => {
      const stats = session.getStats();
      if (!stats) return;
      statusEl.textContent = `${stats.mode} · ${stats.backend} · ${stats.frameTimeMs.toFixed(1)} ms`;
      const modeBtn = root.querySelector('#explore-mode');
      if (modeBtn) modeBtn.textContent = stats.mode === 'fly' ? 'Fly' : 'Walk';
    };
    hudTimer = window.setInterval(refresh, 200);
    refresh();
    canvas.focus();
    return session;
  }

  function close() {
    root.classList.add('is-hidden');
    root.hidden = true;
    if (hudTimer) {
      clearInterval(hudTimer);
      hudTimer = 0;
    }
    if (session) {
      session.dispose();
      session = null;
    }
  }

  return { open, close, isOpen: () => Boolean(session) };
}
