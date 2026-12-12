export const $ = (s, r = document) => r.querySelector(s);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (n) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(n);
export async function api(path, { method = 'GET', body, headers = {}, form } = {}) {
  const h = { ...headers }; let b;
  if (form) b = form; else if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
  const r = await fetch(path, { method, headers: h, body: b });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}
export const fileForm = (file, fields = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); f.append('file', file); return f; };
export const getPos = () => new Promise((ok, ko) => navigator.geolocation
  ? navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }), () => ko(new Error('No se pudo obtener tu ubicación. Activa el GPS y da permiso.')), { enableHighAccuracy: true, timeout: 20000 })
  : ko(new Error('Tu navegador no soporta geolocalización')));
