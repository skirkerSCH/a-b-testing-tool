// Shared browser helpers for the student, teacher, and presenter pages.

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** JSON API call. Pass { blob } in opts to upload a raw image body instead of JSON. */
export async function api(method, url, body, opts = {}) {
  const headers = { 'X-Requested-With': 'adab' };
  let payload;
  if (opts.blob) {
    headers['Content-Type'] = opts.blob.type || 'image/jpeg';
    payload = opts.blob;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your internet connection and try again.");
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  if (!res.ok) throw new ApiError(res.status, data?.error || `Request failed (${res.status}).`);
  return data;
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(message, type = '') {
  let host = $('.toast-host');
  if (!host) {
    host = document.createElement('div');
    host.className = 'toast-host';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => el.remove(), type === 'error' ? 6000 : 3200);
}

export function openLightbox(src, alt = 'Ad') {
  const lb = document.createElement('div');
  lb.className = 'lightbox';
  lb.setAttribute('role', 'dialog');
  lb.setAttribute('aria-label', 'Enlarged ad');
  lb.innerHTML = `<button class="lb-close" aria-label="Close">✕</button><img alt="${esc(alt)}" src="${esc(src)}">`;
  const close = () => {
    lb.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  lb.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  document.body.appendChild(lb);
  $('.lb-close', lb).focus();
}

export function orientationLabel(o) {
  return { landscape: 'Landscape', portrait: 'Portrait', square: 'Square' }[o] || '';
}

function loadImageEl(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode'));
    img.src = url;
  });
}

/**
 * Read an image file, fix its rotation, shrink it to at most `maxDim` px on the
 * long side, and re-encode as JPEG. Keeps the original aspect ratio, so square,
 * portrait and landscape ads all survive intact.
 */
export async function prepareImage(file, maxDim = 2000) {
  if (!file) throw new Error('No file chosen.');
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error('Please choose an image file (JPG, PNG, WebP, or GIF).');
  }
  if (file.size > 40 * 1024 * 1024) throw new Error('That file is huge (over 40 MB). Please export a smaller version.');
  let source;
  let w;
  let h;
  const objectUrl = URL.createObjectURL(file);
  try {
    try {
      source = await createImageBitmap(file, { imageOrientation: 'from-image' });
      w = source.width;
      h = source.height;
    } catch {
      source = await loadImageEl(objectUrl);
      w = source.naturalWidth;
      h = source.naturalHeight;
    }
  } catch {
    URL.revokeObjectURL(objectUrl);
    throw new Error("This browser can't open that image type (iPhone HEIC photos often cause this). Save it as JPG or PNG and try again.");
  }
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; // transparent PNGs get a white background instead of black
  ctx.fillRect(0, 0, cw, ch);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, cw, ch);
  URL.revokeObjectURL(objectUrl);
  if (source.close) source.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
  if (!blob) throw new Error('Could not process that image. Try a different file.');
  return { blob, width: cw, height: ch };
}

/** An <img> inside a frame whose shape matches the image's own aspect ratio. */
export function adFrame(ad, { alt = 'Ad', zoom = true, maxH } = {}) {
  const ar = ad.width && ad.height ? (ad.width / ad.height).toFixed(4) : '1';
  const style = `--ar:${ar};${maxH ? `--max-h:${maxH};` : ''}`;
  return `<div class="ad-frame" style="${style}">
    <img src="${esc(ad.url)}" alt="${esc(alt)}" loading="lazy" decoding="async">
    ${zoom ? `<button type="button" class="zoom-btn" data-zoom="${esc(ad.url)}" aria-label="Enlarge ${esc(alt)}">⤢</button>` : ''}
  </div>`;
}

export function thumb(ad, alt = 'Ad', emptyText = 'Not uploaded') {
  if (!ad) return `<div class="thumb empty">${esc(emptyText)}</div>`;
  return `<div class="thumb"><img src="${esc(ad.url)}" alt="${esc(alt)}" loading="lazy" decoding="async">
    <button type="button" class="zoom-btn" data-zoom="${esc(ad.url)}" aria-label="Enlarge ${esc(alt)}">⤢</button></div>`;
}

/** Wire up any [data-zoom] buttons inside root (event delegation). */
export function enableZoom(root = document) {
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-zoom]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    openLightbox(btn.dataset.zoom, btn.getAttribute('aria-label')?.replace(/^Enlarge /, '') || 'Ad');
  }, true);
}

export function histogram(distribution) {
  const max = Math.max(1, ...distribution);
  const cols = distribution
    .map((n) => `<div class="col"><span class="n">${n || ''}</span><div class="bar" style="height:${(n / max) * 100}%"></div></div>`)
    .join('');
  const axis = distribution.map((_, i) => `<span>${i + 1}</span>`).join('');
  return `<div class="histo" role="img" aria-label="Ratings from 1 to 10: ${distribution.join(', ')}">${cols}</div><div class="histo-axis">${axis}</div>`;
}

export function medal(rank) {
  const m = { 1: '🥇', 2: '🥈', 3: '🥉' }[rank];
  return m ? `<span class="medal" role="img" aria-label="Rank ${rank}">${m}</span>` : `#${rank}`;
}

export function timeAgo(iso) {
  if (!iso) return '';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hr ago`;
  return new Date(iso).toLocaleDateString();
}

/** Run fn every `ms`, skipping while the tab is hidden or a previous run is still going. */
export function poll(fn, ms) {
  let busy = false;
  const tick = async () => {
    if (busy || document.hidden) return;
    busy = true;
    try { await fn(); } catch { /* ignore transient errors */ } finally { busy = false; }
  };
  const id = setInterval(tick, ms);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  return () => clearInterval(id);
}
