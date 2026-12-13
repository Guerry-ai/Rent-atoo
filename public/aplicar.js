import { $, esc, money, api, fileForm, getPos } from './common.js';
import { openCamera } from './capture.js';

const LS = 'ra_app';
let S = null, cfg = {}, legal = null, idx = 0, tmp = {};
const hdr = () => ({ 'x-app-token': S.token });
const url = new URLSearchParams(location.search);

const PLATFORMS = { uber: 'Uber', didi: 'DiDi', indrive: 'inDrive', cabify: 'Cabify', beat: 'Beat', otra: 'Otra' };
const input = (n, label, v = '', o = {}) => `<label>${label}</label><input name="${n}" value="${esc(v)}" ${o.type ? `type="${o.type}"` : ''} ${o.attrs || ''}>`;
const select = (n, label, opts, v) => `<label>${label}</label><select name="${n}"><option value="">Selecciona…</option>${Object.entries(opts).map(([k, t]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
const fileOf = (kind, plat) => S.files.find((f) => f.kind === kind && (!plat || f.meta.platform === plat));
// Cada documento: "Subir archivo" y, si aplica, "Tomar foto" con cámara integrada (frente/reverso con guía de encuadre).
function upload(kind, title, hint, { capture, guide, geo, plat, pdf } = {}) {
  const f = fileOf(kind, plat), thumb = f ? (f.mime === 'application/pdf' ? '<span style="font-size:1.8rem">📄</span>' : `<img src="${f.url}" alt="" style="width:64px;height:44px;object-fit:cover;border-radius:6px">`) : '';
  return `<div class="up ${f ? 'done' : ''}" data-kind="${kind}" ${plat ? `data-plat="${plat}"` : ''} data-title="${esc(title)}" ${capture ? `data-cam="${capture}"` : ''} ${guide ? `data-guide="${guide}"` : ''}>
    ${thumb}<span>${f ? '✅ ' : ''}${title}<small>${hint || ''}${geo && f ? ` · 📍 ${f.meta.lat.toFixed(5)}, ${f.meta.lng.toFixed(5)}` : ''}</small></span>
    <input type="file" hidden accept="image/*${pdf ? ',application/pdf' : ''}">
    <button type="button" class="ghost" data-act="file">${f ? 'Reemplazar' : '⬆ Subir'}</button>${capture ? '<button type="button" data-act="cam">📷 Tomar foto</button>' : ''}</div>`;
}
const modelBtn = () => '<button type="button" class="ghost" data-model>📄 Descargar modelo de contrato</button>';
const REQ_DOCS = [['cedula_frente', 'Cédula · frente', { capture: 'environment', guide: 'card' }], ['cedula_reverso', 'Cédula · reverso', { capture: 'environment', guide: 'card' }],
  ['selfie_identidad', 'Selfie con tu cédula', { capture: 'user' }], ['licencia', 'Licencia · frente', { capture: 'environment', guide: 'card' }], ['licencia_reverso', 'Licencia · reverso', { capture: 'environment', guide: 'card' }],
  ['selfie_domicilio', 'Selfie en tu domicilio', { capture: 'user', geo: true }], ['soporte_vivienda', 'Soporte de vivienda', { capture: 'environment', pdf: true }],
  ['parqueadero_foto', 'Foto del parqueadero', { capture: 'environment', geo: true }], ['soporte_celular', 'Soporte de línea celular', { capture: 'environment', pdf: true }]];
const vals = () => Object.fromEntries([...document.querySelectorAll('#step [name]')].map((e) => [e.name, e.type === 'checkbox' ? e.checked : e.value]));
const num = (o, ...k) => k.forEach((x) => { if (o[x] !== '' && o[x] != null) o[x] = Number(o[x]); });

const STEPS = [
  { t: 'Tu solicitud', s: 'Revisa el plan que elegiste.', render: () => `<div class="card"><h3>${esc(S.vehicle.brand)} ${esc(S.vehicle.model)}</h3>
      <div class="row"><span>Canon semanal</span><b>${money(S.weeklyRent)}</b></div><div class="row"><span>Plazo de renta</span><b>${S.weeks} semanas</b></div>
      <div class="row"><span>Valor comercial</span><b>${money(S.commercialValue)}</b></div><div class="row"><span>Opción de compra (−${S.discountPct * 100}%)</span><b>${money(S.commercialValue * (1 - S.discountPct))}</b></div>
      <div class="small">Financiable a 36 o 48 meses a ${(S.purchaseEa * 100).toFixed(0)}% E.A.</div></div><p>${modelBtn()}</p><p class="small">El contrato definitivo se firma con DocuSign cuando tu solicitud sea aprobada.</p>
      <p class="small">El proceso toma ~15 minutos. Tu avance se guarda automáticamente en este dispositivo. Ten a la mano: cédula, licencia, capturas de tus apps, soporte de vivienda, factura del celular y contactos de referencia.</p>`, save: async () => {} },
  { t: '¿Quién eres?', s: 'Datos como aparecen en tu cédula.', section: 'personal', render: (d = {}) =>
      input('fullName', 'Nombre completo', d.fullName) + select('docType', 'Tipo de documento', { CC: 'Cédula de ciudadanía', CE: 'Cédula de extranjería', PPT: 'PPT' }, d.docType) +
      input('docNumber', 'Número de documento', d.docNumber, { attrs: 'inputmode="numeric"' }) + input('birthDate', 'Fecha de nacimiento', d.birthDate, { type: 'date' }) +
      input('email', 'Correo electrónico', d.email, { type: 'email' }) + input('phone', 'Celular (a tu nombre)', d.phone, { attrs: 'inputmode="tel" placeholder="3001234567"' }) +
      `<div class="chk"><input type="checkbox" name="whatsapp" ${d.whatsapp ? 'checked' : ''}><span>Este celular tiene WhatsApp activo y este correo es el que reviso: por ahí recibiré avisos y cobros de cuotas vencidas (lo autorizo en la firma)</span></div>` +
      input('city', 'Ciudad de residencia', d.city) + input('licenseNumber', 'N.º licencia de conducción', d.licenseNumber) +
      select('licenseCategory', 'Categoría', { B1: 'B1', B2: 'B2', B3: 'B3', C1: 'C1', C2: 'C2', C3: 'C3' }, d.licenseCategory) + input('licenseExpiry', 'Vencimiento de la licencia', d.licenseExpiry, { type: 'date' }) +
      upload('licencia', 'Licencia de conducción · frente', 'Foto legible, sin reflejos', { capture: 'environment', guide: 'card' }) + upload('licencia_reverso', 'Licencia de conducción · reverso', 'Se ven categorías y restricciones', { capture: 'environment', guide: 'card' }),
    save: async () => { await putSection('personal', vals()); } },
  { t: 'Verifica tu identidad', s: 'Fotos nítidas, sin reflejos. Se usan solo para validar que eres tú.', render: () =>
      upload('cedula_frente', 'Cédula · frente', 'Que se lean todos los datos', { capture: 'environment', guide: 'card' }) + upload('cedula_reverso', 'Cédula · reverso', '', { capture: 'environment', guide: 'card' }) +
      upload('selfie_identidad', 'Selfie sosteniendo tu cédula', 'Rostro y documento visibles', { capture: 'user' }), need: ['cedula_frente', 'cedula_reverso', 'selfie_identidad'] },
  { t: 'Tu experiencia en plataformas', s: 'Reporta cada app en la que conduces y sube la captura de tu perfil con calificación.', section: 'apps', render: (d = {}) => {
      const list = d.apps?.length ? d.apps : [{ platform: 'uber' }];
      tmp.apps = tmp.apps || list;
      return tmp.apps.map((a, i) => `<div class="sub-card" data-i="${i}">${select('platform', 'Plataforma', PLATFORMS, a.platform)}
        ${input('rating', 'Calificación (0–5)', a.rating ?? '', { attrs: 'inputmode="decimal"' })}${input('trips', 'Viajes completados', a.trips ?? '', { attrs: 'inputmode="numeric"' })}
        ${input('monthsActive', 'Meses de antigüedad', a.monthsActive ?? '', { attrs: 'inputmode="numeric"' })}${input('acceptance', 'Tasa de aceptación % (opcional)', a.acceptance ?? '')}
        ${a.platform ? upload('score_app', `Captura de ${PLATFORMS[a.platform]}`, 'Perfil con calificación y viajes', { plat: a.platform }) : ''}
        ${tmp.apps.length > 1 ? '<button type="button" class="ghost" data-rm>Quitar</button>' : ''}</div>`).join('') + '<button type="button" class="ghost" id="addApp">+ Agregar otra plataforma</button>';
    },
    bind: () => { $('#addApp').onclick = () => { tmp.apps = readApps(); tmp.apps.push({}); show(); };
      document.querySelectorAll('[data-rm]').forEach((b) => b.onclick = () => { tmp.apps = readApps(); tmp.apps.splice(+b.closest('[data-i]').dataset.i, 1); show(); });
      document.querySelectorAll('.sub-card select[name=platform]').forEach((s) => s.onchange = () => { tmp.apps = readApps(); show(); }); },
    save: async () => { const apps = readApps(); await putSection('apps', { apps }); tmp.apps = apps; } },
  { t: 'Tu domicilio', s: 'Comprobaremos tu dirección con una selfie frente a tu vivienda donde se vea la placa de nomenclatura.', section: 'domicilio', render: (d = {}) =>
      input('address', 'Dirección', d.address) + input('neighborhood', 'Barrio', d.neighborhood) + input('city', 'Ciudad', d.city) +
      input('monthsAtAddress', 'Meses viviendo allí', d.monthsAtAddress ?? '', { attrs: 'inputmode="numeric"' }) +
      select('housing', 'Tu vivienda es', { propietario: 'Propia', arrendatario: 'Arrendada', familiar: 'Familiar' }, d.housing) +
      `<div id="arr" ${d.housing === 'arrendatario' ? '' : 'hidden'}>${input('landlordName', 'Nombre del arrendador', d.landlordName)}${input('landlordPhone', 'Celular del arrendador', d.landlordPhone)}${input('rent', 'Canon mensual', d.rent ?? '')}</div>` +
      upload('selfie_domicilio', 'Selfie en tu domicilio', 'Tú + fachada con la placa/nomenclatura legible. Se registra tu ubicación.', { capture: 'user', geo: true }) +
      upload('soporte_vivienda', 'Soporte de vivienda', 'Contrato de arrendamiento, o certificado de tradición/escritura si eres propietario (foto o PDF)', { capture: 'environment', pdf: true }),
    bind: () => { document.querySelector('[name=housing]').onchange = (e) => { $('#arr').hidden = e.target.value !== 'arrendatario'; }; },
    save: async () => { const v = vals(); num(v, 'monthsAtAddress', 'rent'); await putSection('domicilio', v); } },
  { t: 'Dónde parquearás el vehículo', s: 'Ubícate en el parqueadero para registrar las coordenadas.', section: 'parqueadero', render: (d = {}) =>
      select('type', 'Tipo de parqueadero', { propio: 'Propio', arrendado: 'Arrendado', copropiedad: 'Copropiedad / conjunto', publico: 'Público' }, d.type) + input('address', 'Dirección del parqueadero', d.address) +
      `<div class="chk"><input type="checkbox" name="covered" ${d.covered ? 'checked' : ''}><span>Es cubierto</span></div><div class="chk"><input type="checkbox" name="secured" ${d.secured ? 'checked' : ''}><span>Tiene vigilancia / acceso controlado</span></div>` +
      `<input type="hidden" name="lat" value="${d.lat ?? ''}"><input type="hidden" name="lng" value="${d.lng ?? ''}">
       <button type="button" class="ghost" id="gps">📍 Usar mi ubicación actual</button> <span class="small" id="gpsout">${d.lat ? `${d.lat.toFixed(5)}, ${d.lng.toFixed(5)}` : 'Sin ubicación'}</span>` +
      upload('parqueadero_foto', 'Foto del parqueadero', 'Se registra tu ubicación al tomarla', { capture: 'environment', geo: true }),
    bind: () => { $('#gps').onclick = async () => { try { const p = await getPos(); document.querySelector('[name=lat]').value = p.lat; document.querySelector('[name=lng]').value = p.lng; $('#gpsout').textContent = `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)} (±${Math.round(p.accuracy)} m)`; } catch (e) { err(e.message); } }; },
    save: async () => { const v = vals(); num(v, 'lat', 'lng'); await putSection('parqueadero', v); } },
  { t: 'Tu celular y referencias', s: 'La línea debe estar a tu nombre. Necesitamos 2 referencias comerciales con celular propio.', section: 'celular', render: (d = {}) => {
      tmp.refs = tmp.refs || (d.references?.length ? d.references : [{}, {}]);
      return input('carrier', 'Operador', d.carrier) + select('plan', 'Tipo de línea', { prepago: 'Prepago', pospago: 'Pospago' }, d.plan) +
        `<div class="chk"><input type="checkbox" name="ownName" ${d.ownName ? 'checked' : ''}><span>Declaro que mi línea celular está a mi nombre</span></div>` +
        upload('soporte_celular', 'Soporte de la línea a tu nombre', 'Factura, captura de Mi Claro/Movistar/Tigo o contrato', { capture: 'environment', pdf: true }) +
        tmp.refs.map((r, i) => `<div class="sub-card" data-r="${i}"><b>Referencia ${i + 1}</b>${input('name', 'Nombre', r.name)}${input('company', 'Empresa o negocio', r.company)}${input('relationship', 'Relación comercial', r.relationship)}${input('phone', 'Celular', r.phone)}</div>`).join('') +
        (tmp.refs.length < 5 ? '<button type="button" class="ghost" id="addRef">+ Otra referencia</button>' : '');
    },
    bind: () => { $('#addRef') && ($('#addRef').onclick = () => { tmp.refs = readRefs(); tmp.refs.push({}); show(); }); },
    save: async () => { const v = vals(); const references = readRefs(); await putSection('celular', { carrier: v.carrier, plan: v.plan, ownName: v.ownName, references }); tmp.refs = references; } },
  { t: '¿Tienes otros vehículos?', s: 'Debes reportar todo vehículo que sea tuyo o esté bajo tu tenencia.', section: 'vehiculos', render: (d = {}) => {
      tmp.has = tmp.has ?? d.hasOtherVehicles; tmp.veh = tmp.veh || (d.vehicles?.length ? d.vehicles : [{}]);
      return `<div class="chk"><input type="radio" name="has" value="no" ${tmp.has === false ? 'checked' : ''}><span>No tengo otros vehículos</span></div><div class="chk"><input type="radio" name="has" value="si" ${tmp.has === true ? 'checked' : ''}><span>Sí tengo</span></div>
        <div id="vl" ${tmp.has ? '' : 'hidden'}>${tmp.veh.map((v, i) => `<div class="sub-card" data-v="${i}">${input('plate', 'Placa', v.plate, { attrs: 'style="text-transform:uppercase"' })}${input('brand', 'Marca', v.brand)}${input('model', 'Modelo', v.model)}${input('year', 'Año', v.year ?? '')}${select('ownership', 'Propiedad', { propio: 'Propio', leasing: 'Leasing', familiar: 'Familiar', prendado: 'Con prenda' }, v.ownership)}</div>`).join('')}<button type="button" class="ghost" id="addV">+ Otro vehículo</button></div>`;
    },
    bind: () => { document.querySelectorAll('[name=has]').forEach((r) => r.onchange = () => { tmp.has = r.value === 'si'; $('#vl').hidden = !tmp.has; });
      $('#addV').onclick = () => { tmp.veh = readVeh(); tmp.veh.push({}); show(); }; },
    save: async () => { if (tmp.has == null) throw new Error('Indica si posees otros vehículos'); const vehicles = tmp.has ? readVeh() : []; await putSection('vehiculos', { hasOtherVehicles: tmp.has, vehicles }); tmp.veh = vehicles.length ? vehicles : [{}]; } },
  { t: 'Revisa tus documentos', s: 'Verifica que todo esté nítido y completo. Puedes subir archivos o tomar las fotos con la cámara (frente y reverso).', render: () =>
      REQ_DOCS.map(([k, t, o]) => upload(k, t, '', o)).join('') + (() => { const apps = (S.data.apps?.apps || []).map((a) => a.platform);
        return apps.map((pl) => upload('score_app', `Captura de ${PLATFORMS[pl]}`, '', { plat: pl })).join(''); })() +
      `<h4>Documentos adicionales (opcional)</h4>${S.files.filter((f) => f.kind === 'otro').map((f) => `<div class="up done"><span>✅ ${esc(f.meta.label || 'Documento')}</span><button type="button" class="ghost" data-del="${f.id}">Quitar</button></div>`).join('')}
       ${input('otroLabel', 'Descripción (ej. certificado laboral)', '')}<div class="up" data-kind="otro" data-title="Documento adicional" data-cam="environment"><span>Documento adicional<small>PDF o imagen</small></span><input type="file" hidden accept="image/*,application/pdf"><button type="button" class="ghost" data-act="file">⬆ Subir</button><button type="button" data-act="cam">📷 Tomar foto</button></div>
       <p>${modelBtn()}</p>`,
    save: async () => { await reload(true); const miss = REQ_DOCS.filter(([k]) => !fileOf(k)).map(([, t]) => t); if (miss.length) throw new Error('Faltan documentos: ' + miss.join(', ')); } },
  { t: 'Autorizaciones y juramento', s: 'Lee y acepta cada autorización. Sin ellas no podemos validar tu perfil.', render: () =>
      legal.consents.map((c) => `<div><b>${esc(c.title)}</b><div class="legal">${esc(c.text)}</div><div class="chk"><input type="checkbox" data-c="${c.id}"><span>Acepto</span></div></div>`).join('') +
      `<p class="small">Al continuar se abrirá <b>DocuSign</b> para que firmes electrónicamente un único documento con estas autorizaciones y tu declaración. Se conserva el documento firmado y su certificado de finalización.</p><p>${modelBtn()}</p>`,
    final: true },
];
const readApps = () => [...document.querySelectorAll('[data-i]')].map((c) => { const o = Object.fromEntries([...c.querySelectorAll('[name]')].map((e) => [e.name, e.value])); num(o, 'rating', 'trips', 'monthsActive', 'acceptance'); return o; });
const readRefs = () => [...document.querySelectorAll('[data-r]')].map((c) => Object.fromEntries([...c.querySelectorAll('[name]')].map((e) => [e.name, e.value])));
const readVeh = () => [...document.querySelectorAll('[data-v]')].map((c) => { const o = Object.fromEntries([...c.querySelectorAll('[name]')].map((e) => [e.name, e.value])); o.plate = (o.plate || '').toUpperCase(); num(o, 'year'); return o; });

async function putSection(n, body) { await api(`/api/applications/${S.id}/sections/${n}`, { method: 'PUT', body, headers: hdr() }); S.data[n] = body; }
async function reload(filesOnly) { const d = await api(`/api/applications/${S.id}`, { headers: hdr() }); if (filesOnly) Object.assign(S, { files: d.files, missing: d.missing, status: d.status }); else Object.assign(S, d); }
const err = (m) => { let e = $('#err'); if (!e) { e = document.createElement('div'); e.id = 'err'; e.className = 'msg err'; $('#step').append(e); } e.textContent = m; e.scrollIntoView({ block: 'center' }); };

function snapshot(st) {
  const sec = st.section; if (!sec) return;
  if (sec === 'apps') tmp.apps = readApps();
  else if (sec === 'vehiculos') tmp.veh = readVeh();
  else if (sec === 'celular') { const v = vals(); tmp.refs = readRefs(); S.data.celular = { ...(S.data.celular || {}), carrier: v.carrier, plan: v.plan, ownName: v.ownName }; }
  else { const v = vals(); num(v, 'monthsAtAddress', 'rent', 'lat', 'lng'); S.data[sec] = { ...(S.data[sec] || {}), ...v }; }
}
function show() {
  const st = STEPS[idx];
  $('#pl').textContent = `Paso ${idx + 1} de ${STEPS.length}`; $('#pb').style.width = `${((idx + 1) / STEPS.length) * 100}%`;
  $('#step').innerHTML = `<h2>${st.t}</h2><p class="sub">${st.s}</p><div id="f">${st.render(st.section ? S.data[st.section] : undefined)}</div>`;
  $('#back').style.visibility = idx ? 'visible' : 'hidden'; $('#next').textContent = st.final ? 'Firmar con DocuSign' : 'Continuar';
  st.bind?.();
  const st2 = st;
  document.querySelectorAll('.up').forEach((u) => {
    const inp = u.querySelector('input'), doUp = async (file) => {
      const btns = [...u.querySelectorAll('button')]; btns.forEach((b) => { b.disabled = true; }); const first = btns[0]; first.textContent = 'Subiendo…';
      try {
        const k = u.dataset.kind, fields = { kind: k, capturedAt: new Date().toISOString() };
        if (u.dataset.plat) fields.platform = u.dataset.plat;
        if (k === 'otro') fields.label = document.querySelector('[name=otroLabel]')?.value || '';
        if (k === 'selfie_domicilio' || k === 'parqueadero_foto') Object.assign(fields, await getPos());
        await api(`/api/applications/${S.id}/files`, { method: 'POST', headers: hdr(), form: fileForm(file, fields) });
        snapshot(st2); await reload(true); show();
      } catch (e) { btns.forEach((b) => { b.disabled = false; }); first.textContent = 'Reintentar'; err(e.message); }
    };
    u.querySelector('[data-act=file]').onclick = () => inp.click();
    inp.onchange = () => { if (inp.files[0]) doUp(inp.files[0]); };
    const cam = u.querySelector('[data-act=cam]');
    if (cam) cam.onclick = async () => { const f = await openCamera({ facing: u.dataset.cam, guide: u.dataset.guide || null, title: u.dataset.title }); if (f) doUp(f); };
  });
  document.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => { try { await api(`/api/applications/${S.id}/files/${b.dataset.del}`, { method: 'DELETE', headers: hdr() }); snapshot(st2); await reload(true); show(); } catch (e) { err(e.message); } });
  document.querySelectorAll('[data-model]').forEach((b) => b.onclick = async () => {
    try { const r = await fetch(`/api/applications/${S.id}/contract-model`, { headers: hdr() }); if (!r.ok) throw new Error('No se pudo generar el modelo');
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = 'modelo-contrato.pdf'; a.click(); } catch (e) { err(e.message); } });
}

$('#back').onclick = () => { if (idx) { idx--; show(); } };
$('#next').onclick = async () => {
  const st = STEPS[idx], b = $('#next'); b.disabled = true; $('#err')?.remove();
  try {
    if (st.final) {
      if (!S.signingAvailable) throw new Error('La firma electrónica no está disponible en este momento. Intenta más tarde.');
      const consents = [...document.querySelectorAll('[data-c]')].filter((c) => c.checked).map((c) => c.dataset.c);
      const r = await api(`/api/applications/${S.id}/signature`, { method: 'POST', headers: hdr(), body: { consents } });
      location.href = r.signingUrl; return;
    }
    await st.save?.();
    for (const k of st.need || []) if (!fileOf(k)) throw new Error('Sube todos los documentos para continuar');
    if (st.section === 'personal' && !(fileOf('licencia') && fileOf('licencia_reverso'))) throw new Error('Sube o toma la licencia por el frente y por el reverso');
    if (st.section === 'apps') for (const a of tmp.apps) if (!fileOf('score_app', a.platform)) throw new Error(`Sube la captura de ${PLATFORMS[a.platform]}`);
    if (st.section === 'domicilio') for (const k of ['selfie_domicilio', 'soporte_vivienda']) if (!fileOf(k)) throw new Error('Sube la selfie del domicilio y el soporte de vivienda');
    if (st.section === 'parqueadero' && !fileOf('parqueadero_foto')) throw new Error('Sube la foto del parqueadero');
    if (st.section === 'celular' && !fileOf('soporte_celular')) throw new Error('Sube el soporte de tu línea celular');
    idx++; show(); scrollTo(0, 0);
  } catch (e) { err(e.message); } finally { b.disabled = false; }
};

(async () => {
  cfg = await api('/api/config'); legal = await api('/api/legal');
  try { S = JSON.parse(localStorage.getItem(LS) || 'null'); if (S) await reload(); } catch { S = null; localStorage.removeItem(LS); }
  if (!S || S.status !== 'borrador') {
    const c = await api('/api/applications', { method: 'POST', body: { vehicle: url.get('vehicle') || 'nammi-430-plus', down: Number(url.get('down')) || undefined, weeks: Number(url.get('weeks')) || 104 } });
    S = { id: c.id, token: c.token }; await reload();
  }
  localStorage.setItem(LS, JSON.stringify({ id: S.id, token: S.token }));
  if (url.get('docusign')) {
    history.replaceState(null, '', location.pathname);
    const ev = url.get('event'), last = STEPS.length - 1;
    if (ev === 'signing_complete') {
      try { const r = await api(`/api/applications/${S.id}/submit`, { method: 'POST', headers: hdr() }); localStorage.removeItem(LS);
        $('#step').innerHTML = `<h2>¡Solicitud enviada! 🎉</h2><p class="sub">Tu referencia es <b>${r.reference || 'registrada'}</b>. Firmaste con DocuSign; validaremos tu información y te contactaremos al celular registrado.</p>`;
        document.querySelector('.foot').remove(); return; }
      catch (e) { idx = last; show(); err(e.message); return; }
    }
    idx = last; show();
    err({ decline: 'Rechazaste la firma. Puedes intentarlo de nuevo.', cancel: 'Cancelaste la firma. Puedes retomarla cuando quieras.', ttl_expired: 'El enlace de firma expiró. Inicia la firma de nuevo.' }[ev] || 'La firma no se completó. Inicia la firma de nuevo.');
    return;
  }
  show();
})().catch((e) => { $('#step').innerHTML = `<p class="err">${esc(e.message)}</p>`; });
