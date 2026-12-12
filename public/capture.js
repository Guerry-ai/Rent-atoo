// Captura de documentos con la cámara del dispositivo (getUserMedia) con guía de encuadre y chequeo básico de calidad.
// Si no hay cámara/permiso/HTTPS, cae al selector nativo (input capture). Devuelve un File JPEG o null si se cancela.
const el = (h) => { const t = document.createElement('template'); t.innerHTML = h.trim(); return t.content.firstChild; };

function quality(canvas) {
  const w = 320, h = Math.round((canvas.height / canvas.width) * w), c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(canvas, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, g = new Float32Array(w * h); let sum = 0;
  for (let i = 0; i < g.length; i++) { g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; sum += g[i]; }
  let m = 0, m2 = 0, n = 0;
  for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) { const i = yy * w + xx, l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]; m += l; m2 += l * l; n++; }
  return { brightness: sum / g.length, sharpness: m2 / n - (m / n) ** 2 };
}

function nativeFallback(facing) {
  return new Promise((ok) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.setAttribute('capture', facing);
    i.onchange = () => ok(i.files[0] || null); i.oncancel = () => ok(null); i.click();
  });
}

export async function openCamera({ facing = 'environment', guide = null, title = 'Tomar foto' } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) return nativeFallback(facing);
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }); }
  catch { return nativeFallback(facing); }
  return new Promise((ok) => {
    const m = el(`<div style="position:fixed;inset:0;z-index:99;background:#000;display:flex;flex-direction:column">
      <div style="padding:10px;color:#fff;text-align:center">${title}</div>
      <div style="position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:hidden">
        <video autoplay playsinline muted style="max-width:100%;max-height:100%"></video>
        <img hidden style="max-width:100%;max-height:100%">
        ${guide === 'card' ? '<div style="position:absolute;width:82%;max-width:520px;aspect-ratio:1.586;border:3px dashed #2ee6a6;border-radius:14px;box-shadow:0 0 0 999px rgba(0,0,0,.45)"></div>' : ''}
      </div>
      <div id="cw" style="color:#ffd166;text-align:center;min-height:22px;padding:4px"></div>
      <div style="display:flex;gap:10px;justify-content:center;padding:12px">
        <button data-a="cancel" style="background:#333;color:#fff">Cancelar</button><button data-a="shot">📸 Capturar</button>
        <button data-a="retry" hidden style="background:#333;color:#fff">Repetir</button><button data-a="use" hidden>Usar foto</button></div></div>`);
    const v = m.querySelector('video'), img = m.querySelector('img'), btn = (a) => m.querySelector(`[data-a=${a}]`), warn = m.querySelector('#cw');
    v.srcObject = stream; document.body.append(m);
    let blob = null;
    const close = (r) => { stream.getTracks().forEach((t) => t.stop()); m.remove(); ok(r); };
    const state = (shot) => { v.hidden = !shot; img.hidden = shot; btn('shot').hidden = !shot; btn('retry').hidden = shot; btn('use').hidden = shot; if (shot) warn.textContent = ''; };
    btn('cancel').onclick = () => close(null);
    btn('retry').onclick = () => state(true);
    btn('shot').onclick = () => {
      const c = document.createElement('canvas'), s = Math.min(1, 1920 / Math.max(v.videoWidth, v.videoHeight));
      c.width = Math.round(v.videoWidth * s); c.height = Math.round(v.videoHeight * s); c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      const q = quality(c);
      warn.textContent = q.brightness < 45 ? 'La imagen está muy oscura: busca más luz.' : q.sharpness < 40 ? 'La imagen parece borrosa: enfoca y mantén firme el dispositivo.' : '';
      c.toBlob((b) => { blob = b; img.src = URL.createObjectURL(b); state(false); }, 'image/jpeg', 0.9);
    };
    btn('use').onclick = () => close(new File([blob], `captura-${Date.now()}.jpg`, { type: 'image/jpeg' }));
  });
}
