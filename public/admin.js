import { $, esc, money, api } from './common.js';
const H = () => ({ authorization: 'Bearer ' + sessionStorage.ra_token });
const TABS = { sol: ['admin', 'analista'], flota: ['admin', 'analista'], serv: ['admin', 'servicio'], rep: ['admin', 'servicio', 'analista'], kb: ['admin', 'servicio', 'analista'], insp: ['admin', 'analista', 'servicio', 'inspector'], cont: ['admin', 'contador'], cart: ['admin', 'gerente', 'analista'], conc: ['admin', 'contador', 'gerente'], pred: ['admin', 'gerente', 'analista', 'servicio'], integ: ['admin', 'gerente'], riesgo: ['admin', 'gerente', 'analista'], seg: ['admin', 'gerente', 'analista'], noti: ['admin', 'gerente', 'analista'], mer: ['admin', 'gerente', 'analista'], users: ['admin'], audit: ['admin'] };
const A = (p, o = {}) => api('/api/admin' + p, { ...o, headers: H() });
const pill = (s) => `<span class="pill ${/sin_hallazgos|aprobada|completada|realizado/.test(s) ? 'ok' : /con_hallazgos|rechazada|error/.test(s) ? 'bad' : 'warn'}">${esc(s)}</span>`;
const LABEL = { cedula_frente: 'Cédula frente', cedula_reverso: 'Cédula reverso', selfie_identidad: 'Selfie con cédula', licencia: 'Licencia frente', licencia_reverso: 'Licencia reverso', otro: 'Documento adicional', score_app: 'Score app', selfie_domicilio: 'Selfie domicilio', soporte_vivienda: 'Soporte vivienda', parqueadero_foto: 'Parqueadero', soporte_celular: 'Soporte celular', docusign_firmado: 'Autorizaciones firmadas (DocuSign)', docusign_certificado: 'Certificado DocuSign' };

$('#go').onclick = async () => {
  try { const r = await api('/api/auth/login', { method: 'POST', body: { email: $('#em').value, password: $('#pw').value } }); sessionStorage.ra_token = r.token; $('#pw').value = ''; boot(); }
  catch (e) { $('#m').textContent = e.message; }
};
$('#out').onclick = async (e) => { e.preventDefault(); try { await api('/api/auth/logout', { method: 'POST', headers: H() }); } catch {} sessionStorage.removeItem('ra_token'); location.reload(); };
document.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('#main > section').forEach((s) => s.hidden = s.id !== 't-' + b.dataset.t);
  ({ sol, flota, serv, rep, kb, insp, cont, cart, pred, conc, integ, riesgo, seg, noti, mer, users, audit })[b.dataset.t]();
});

async function sol() {
  const l = await A('/applications');
  $('#t-sol').innerHTML = `<table><thead><tr><th>#</th><th>Solicitante</th><th>Doc</th><th>Vehículo</th><th>Cuota</th><th>Estado</th><th>Verif. pend.</th><th>Hallazgos</th><th></th></tr></thead><tbody>${l.map((a) =>
    `<tr><td>${a.id}</td><td>${esc(a.full_name)}<br><span class="small">${esc(a.phone)}</span></td><td>${esc(a.doc_number)}</td><td>${esc(a.vehicle)}</td><td>${money(a.weekly_payment)} × ${a.weeks}</td><td>${pill(a.status)}</td><td>${a.pending_checks}</td><td class="${a.flagged ? 'neg' : ''}">${a.flagged}</td><td><button data-id="${a.id}">Abrir</button></td></tr>`).join('')}</tbody></table><div id="detail"></div>`;
  document.querySelectorAll('[data-id]').forEach((b) => b.onclick = () => detail(b.dataset.id));
}

async function detail(id) {
  const a = await A(`/applications/${id}`), d = a.data, p = d.personal;
  const D = $('#detail');
  D.innerHTML = `<div class="card" style="margin:16px 5vw"><h3>Solicitud #${a.id} · ${esc(p.fullName)} ${pill(a.status)}</h3>
  <div class="two"><div><div class="row"><span>Documento</span><b>${p.docType} ${esc(p.docNumber)}</b></div><div class="row"><span>Nacimiento</span><b>${p.birthDate}</b></div>
   <div class="row"><span>Contacto</span><b>${esc(p.email)} · ${esc(p.phone)}</b></div><div class="row"><span>Licencia</span><b>${esc(p.licenseCategory)} ${esc(p.licenseNumber)} (vence ${p.licenseExpiry})</b></div>
   <div class="row"><span>Domicilio</span><b>${esc(d.domicilio.address)}, ${esc(d.domicilio.neighborhood)} · ${d.domicilio.housing}</b></div>
   <div class="row"><span>Parqueadero</span><b>${esc(d.parqueadero.address)} (${d.parqueadero.type}) <a href="https://maps.google.com/?q=${d.parqueadero.lat},${d.parqueadero.lng}" target="_blank" rel="noopener">mapa</a></b></div>
   <div class="row"><span>Celular</span><b>${esc(d.celular.carrier)} ${d.celular.plan}, a su nombre: ${d.celular.ownName ? 'sí (declarado)' : 'no'}</b></div>
   <div class="row"><span>Otros vehículos</span><b>${d.vehiculos.hasOtherVehicles ? d.vehiculos.vehicles.map((v) => `${esc(v.plate)} ${esc(v.brand)} ${esc(v.model)} ${v.year} (${v.ownership})`).join('; ') : 'Declara no tener'}</b></div></div>
  <div><h4>Plataformas</h4>${d.apps.apps.map((x) => `<div class="row"><span>${esc(x.platform)}</span><b>★${x.rating} · ${x.trips} viajes · ${x.monthsActive} m${x.acceptance != null ? ` · acept. ${x.acceptance}%` : ''}</b></div>`).join('')}
   <h4>Referencias comerciales</h4>${d.celular.references.map((r) => `<div class="row"><span>${esc(r.name)} · ${esc(r.company)}<br><span class="small">${esc(r.relationship)}</span></span><b><a href="tel:${esc(r.phone)}">${esc(r.phone)}</a></b></div>`).join('')}</div></div>
  <h4>Evidencias</h4><div class="thumbs">${a.files.map((f) => `<figure>${f.mime === 'application/pdf' ? `<a href="${f.url}" target="_blank">📄 PDF</a>` : `<a href="${f.url}" target="_blank"><img loading="lazy" src="${f.url}"></a>`}<figcaption>${LABEL[f.kind] || f.kind}${f.meta.label ? ' · ' + esc(f.meta.label) : ''}${f.meta.platform ? ' · ' + f.meta.platform : ''}${f.meta.lat ? `<br>📍 ${f.meta.lat.toFixed(5)}, ${f.meta.lng.toFixed(5)}` : ''}</figcaption></figure>`).join('')}</div>
  <h4>Verificaciones <button class="ghost" id="runChecks">Ejecutar proveedores</button></h4>
  <table><thead><tr><th>Verificación</th><th>Estado</th><th>Notas / ref. informe</th><th></th></tr></thead><tbody>${a.checks.map((c) => `<tr><td>${esc(c.type)}<br><span class="small">${c.category}</span>${c.officialUrl ? ` <a href="${c.officialUrl}" target="_blank" rel="noopener">fuente oficial</a>` : ''}</td>
   <td>${pill(c.status)}<br><span class="small">${esc(c.checked_by || '')} ${esc(c.checked_at || '')}</span></td>
   <td><input data-n="${c.id}" placeholder="Notas" value="${esc(c.notes || '')}"><input data-r="${c.id}" placeholder="Ref. informe" value="${esc(c.report_ref || '')}"></td>
   <td><select data-s="${c.id}">${['pendiente', 'sin_hallazgos', 'con_hallazgos', 'error'].map((s) => `<option ${s === c.status ? 'selected' : ''}>${s}</option>`).join('')}</select><button data-save="${c.id}">Guardar</button></td></tr>`).join('')}</tbody></table>
  <p class="small">Firma electrónica: ${a.signature ? `DocuSign sobre ${esc(a.signature.envelope_id)} · ${esc(a.signature.status)} · ${esc(a.signature.completed_at || '')} · SHA-256 documento ${esc(a.signature.doc_sha256.slice(0, 16))}…${a.signature.simulated ? ' <b class="neg">(SIMULADA)</b>' : ''}` : 'sin firmar'}</p><p class="small">Consentimientos registrados: ${a.consents.length} (versión ${esc(a.consents[0]?.text_version)}, IP ${esc(a.consents[0]?.ip)}, firma “${esc(a.consents[0]?.signature_name)}”, ${esc(a.consents[0]?.accepted_at)}).</p>
  <h4>Decisión</h4><input id="note" placeholder="Nota / justificación" value="${esc(a.review_note || '')}"><br><br>
  <button data-st="en_revision" class="ghost">En revisión</button> <button data-st="aprobada">Aprobar</button> <button data-st="rechazada" class="ghost">Rechazar</button> <label style="display:inline"><input type="checkbox" id="ovr" style="width:auto"> aprobar con verificaciones abiertas (requiere justificación)</label>
  <div class="msg err" id="dm"></div>
  ${a.status === 'aprobada' ? `<h4>Crear contrato</h4><input id="unit" placeholder="ID de unidad (ver Flota)"><input id="start" type="date"><br><br><button id="mk">Crear contrato y estado de cuenta</button>` : ''}
  ${a.contract ? `<p>Contrato #${a.contract.id} desde ${a.contract.start_date}</p>` : ''}</div>`;
  const msg = (t) => { $('#dm').textContent = t; };
  $('#runChecks').onclick = async () => { try { const r = await A(`/applications/${id}/checks/run`, { method: 'POST' }); msg(r.map((x) => `${x.type}: ${x.status}`).join(' · ')); } catch (e) { msg(e.message); } };
  document.querySelectorAll('[data-save]').forEach((b) => b.onclick = async () => { const c = b.dataset.save;
    try { await A(`/checks/${c}`, { method: 'PATCH', body: { status: D.querySelector(`[data-s="${c}"]`).value, notes: D.querySelector(`[data-n="${c}"]`).value, reportRef: D.querySelector(`[data-r="${c}"]`).value } }); detail(id); } catch (e) { msg(e.message); } });
  document.querySelectorAll('[data-st]').forEach((b) => b.onclick = async () => { try { await A(`/applications/${id}`, { method: 'PATCH', body: { status: b.dataset.st, note: $('#note').value, override: $('#ovr').checked } }); detail(id); } catch (e) { msg(e.message); } });
  if ($('#mk')) $('#mk').onclick = async () => { try { const r = await A(`/applications/${id}/contract`, { method: 'POST', body: { unitId: Number($('#unit').value), startDate: $('#start').value || undefined } }); msg(''); prompt('Código de acceso del portal del cliente (entrégaselo; no se vuelve a mostrar):', r.portalToken); detail(id); } catch (e) { msg(e.message); } };
  D.scrollIntoView();
}

async function flota() {
  const [u, c, v] = await Promise.all([A('/units'), A('/contracts'), api('/api/vehicles')]);
  $('#t-flota').innerHTML = `<div class="two"><div class="card"><h3>Unidades</h3><table><thead><tr><th>ID</th><th>Modelo</th><th>Placa</th><th>VIN</th><th>Estado</th></tr></thead><tbody>${u.map((x) => `<tr><td>${x.id}</td><td>${esc(x.model)}</td><td>${esc(x.plate)}</td><td class="small">${esc(x.vin)}</td><td>${pill(x.status)}</td></tr>`).join('')}</tbody></table>
  <h4>Registrar unidad</h4><select id="uv">${v.map((x) => `<option value="${x.id}">${esc(x.model)}</option>`).join('')}</select><input id="vin" placeholder="VIN (17)"><input id="plate" placeholder="Placa"><input id="yr" placeholder="Año"><br><br><button id="addU">Registrar</button><div class="msg err" id="um"></div></div>
  <div class="card"><h3>Contratos</h3><table><thead><tr><th>#</th><th>Cliente</th><th>Placa</th><th>Canon</th><th>Estado</th><th>Firma</th><th></th></tr></thead><tbody>${c.map((x) => `<tr><td>${x.id}</td><td>${esc(x.full_name)}<br><span class="small">${esc(x.phone)}</span></td><td>${esc(x.plate)}</td><td>${money(x.weekly_payment)}</td><td>${pill(x.status)}</td><td>${x.signed_at ? `${pill('sin_hallazgos').replace('sin_hallazgos', 'firmado')} <a href="#" data-docs="${x.id}">documentos</a>` : pill('pendiente').replace('pendiente', 'sin firmar')}</td><td>${x.status === 'activo' ? `<button class="ghost" data-po="${x.id}">Ejercer compra</button>` : ''}</td></tr>`).join('')}</tbody></table><div class="msg err" id="pom"></div></div></div>`;
  document.querySelectorAll('[data-po]').forEach((b) => b.onclick = async () => { const m = prompt('Plazo de la opción de compra en meses (36 o 48):'); if (!m) return;
    try { const r = await A(`/contracts/${b.dataset.po}/purchase-option`, { method: 'POST', body: { months: Number(m) } }); alert(`Cuotas generadas: ${r.installments} de ${money(r.monthlyPayment)}`); flota(); } catch (e) { $('#pom').textContent = e.message; } });
  document.querySelectorAll('[data-docs]').forEach((b) => b.onclick = async (e) => { e.preventDefault(); const d = await A(`/contracts/${b.dataset.docs}/documents`); $('#pom').innerHTML = d.map((f) => `<a href="${f.url}" target="_blank">${esc(f.kind)}</a>`).join(' · '); });
  $('#addU').onclick = async () => { try { await A('/units', { method: 'POST', body: { vehicleId: Number($('#uv').value), vin: $('#vin').value, plate: $('#plate').value, year: Number($('#yr').value) } }); flota(); } catch (e) { $('#um').textContent = e.message; } };
}

async function serv() {
  const [sc, ap, plan] = await Promise.all([A('/service-centers'), A('/appointments'), A('/maintenance-plan')]);
  $('#t-serv').innerHTML = `<div class="two"><div class="card"><h3>Centros de servicio</h3>${sc.map((x) => `<div class="row"><span>${esc(x.name)}<br><span class="small">${esc(x.city)} · ${esc(x.address)}</span></span><b>cupo ${x.capacity}/hora</b></div>`).join('')}
  <h4>Nuevo centro</h4><input id="cn" placeholder="Nombre"><input id="cc" placeholder="Ciudad"><input id="ca" placeholder="Dirección"><input id="cp" placeholder="Teléfono"><input id="ck" placeholder="Cupo por franja" value="2"><br><br><button id="addC">Crear</button><div class="msg err" id="sm"></div>
  <h4>Plan de mantenimiento (referencial: ajustar al manual oficial)</h4>${plan.map((x) => `<div class="row"><span>${esc(x.name)}</span><b>${x.interval_months} m${x.interval_km ? ` / ${x.interval_km} km` : ''}</b></div>`).join('')}</div>
  <div class="card"><h3>Agenda</h3><table><thead><tr><th>Fecha</th><th>Cliente</th><th>Centro</th><th>Estado</th><th></th></tr></thead><tbody>${ap.map((x) => `<tr><td>${esc(x.scheduled_at.replace('T', ' '))}</td><td>${esc(x.full_name)}<br><span class="small">${esc(x.plate)}</span></td><td>${esc(x.center)}</td><td>${pill(x.status)}</td>
  <td>${x.act_id ? `<a href="acta.html?id=${x.act_id}" target="_blank">Acta</a>` : x.status !== 'cancelada' ? `<button data-act="${x.id}" data-veh="${x.vehicle_id}">Generar acta</button>` : ''}</td></tr>`).join('')}</tbody></table><div id="actf"></div></div></div>`;
  $('#addC').onclick = async () => { try { await A('/service-centers', { method: 'POST', body: { name: $('#cn').value, city: $('#cc').value, address: $('#ca').value, phone: $('#cp').value, capacity: Number($('#ck').value) } }); serv(); } catch (e) { $('#sm').textContent = e.message; } };
  document.querySelectorAll('[data-act]').forEach((b) => b.onclick = () => {
    $('#actf').innerHTML = `<h4>Acta de la cita #${b.dataset.act}</h4><input id="oi" placeholder="Odómetro entrada"><input id="oo" placeholder="Odómetro salida"><input id="bi" placeholder="Batería entrada %"><input id="bo" placeholder="Batería salida %">
    <label>Servicios (uno por línea: «idPlan|servicio|costo»; idPlan opcional)</label><textarea id="sv" rows="4" placeholder="1|Revisión general y diagnóstico|0&#10;|Lavado|20000"></textarea>
    <label>Repuestos consumidos (uno por línea: «idRepuesto|cantidad|cobertura»; cobertura = garantia, mantenimiento o cliente)</label><textarea id="pt" rows="3" placeholder="3|1|garantia&#10;7|2|cliente"></textarea><div class="small" id="pl"></div>
    <input id="ob" placeholder="Observaciones"><input id="rb" placeholder="Recibe (nombre)"><br><br><button id="mkAct">Guardar acta</button><div class="msg err" id="am"></div>`;
    A('/parts?vehicle=' + b.dataset.veh).then((l) => { $('#pl').textContent = 'Compatibles: ' + l.map((x) => `${x.id}=${x.name}`).join(' · '); }).catch(() => {});
    $('#mkAct').onclick = async () => { try {
      const services = $('#sv').value.split('\n').map((l) => l.split('|')).filter((x) => x.length >= 2).map(([planId, name, cost]) => ({ planId: Number(planId) || null, name, cost: Number(cost) || 0 }));
      const parts = $('#pt').value.split('\n').map((l) => l.split('|').map((v) => v.trim())).filter((x) => x.length === 3).map(([partId, qty, coverage]) => ({ partId: Number(partId), qty: Number(qty), coverage }));
      await A(`/appointments/${b.dataset.act}/act`, { method: 'POST', body: { parts, odometerIn: $('#oi').value, odometerOut: $('#oo').value, batteryIn: $('#bi').value, batteryOut: $('#bo').value, services, observations: $('#ob').value, receivedBy: $('#rb').value } }); serv(); } catch (e) { $('#am').textContent = e.message; } };
  });
}

const CAT = { garantia: 'Garantía', mantenimiento: 'Mantenimiento' };
async function rep() {
  const me = await api('/api/auth/me', { headers: H() }), canW = ['admin', 'servicio'].includes(me.role);
  const [veh, cts, low] = await Promise.all([api('/api/vehicles'), A('/service-centers'), A('/parts/low-stock')]);
  const sel = $('#rv')?.value || '', cat = $('#rcat')?.value || '', qq = $('#rqq')?.value || '', lo = $('#rlo')?.checked ? '1' : '';
  const l = await A(`/parts?vehicle=${encodeURIComponent(sel)}&category=${cat}&q=${encodeURIComponent(qq)}&lowOnly=${lo}`);
  $('#t-rep').innerHTML = `<div style="padding:0 5vw"><h3>Inventario de repuestos (garantía y mantenimiento)</h3>
   <p class="small">SKU, costos y garantías cargados son referenciales: reemplazar con el listado oficial del fabricante. ${low.length ? `<b class="neg">${low.length} ítems en o bajo el mínimo.</b>` : ''}</p>
   <select id="rv"><option value="">Todos los vehículos</option>${veh.map((v) => `<option value="${v.id}" ${String(v.id) === sel ? 'selected' : ''}>${esc(v.model)}</option>`).join('')}</select>
   <select id="rcat"><option value="">Garantía y mantenimiento</option><option value="garantia" ${cat === 'garantia' ? 'selected' : ''}>Garantía</option><option value="mantenimiento" ${cat === 'mantenimiento' ? 'selected' : ''}>Mantenimiento</option></select>
   <input id="rqq" placeholder="Buscar nombre o SKU" value="${esc(qq)}"> <label><input type="checkbox" id="rlo" ${lo ? 'checked' : ''}> Solo stock bajo</label>
   <table><thead><tr><th>Repuesto</th><th>Cat.</th><th>Vehículos</th><th>Costo</th><th>Garantía</th><th>Stock por centro (mín.)</th>${canW ? '<th></th>' : ''}</tr></thead><tbody>${l.map((x) => `<tr class="${x.active ? '' : 'small'}"><td>${esc(x.name)}<br><span class="small">${esc(x.sku)} · ${esc(x.system)}</span></td><td>${CAT[x.category]}</td>
    <td class="small">${x.vehicles.map((id) => esc(veh.find((v) => v.id === id)?.model || id)).join(', ')}</td><td>${money(x.unitCost)}</td><td class="small">${x.warrantyMonths ? x.warrantyMonths + ' m' : '—'}${x.warrantyKm ? ` / ${x.warrantyKm.toLocaleString('es-CO')} km` : ''}</td>
    <td>${x.stock.map((s) => `<div class="small ${s.low ? 'neg' : ''}">${esc(s.center)}: <b>${s.qty}</b> (${s.minQty})${s.bin ? ' · ' + esc(s.bin) : ''}</div>`).join('') || '<span class="small">Sin existencias</span>'}</td>
    ${canW ? `<td><button class="ghost" data-st="${x.id}">Stock</button> <button class="ghost" data-mv="${x.id}">Historial</button></td>` : ''}</tr>`).join('') || '<tr><td colspan="7" class="small">Sin resultados.</td></tr>'}</tbody></table>
   <div id="rp"></div>
   ${canW ? `<div class="card" style="margin-top:14px"><h4>Nuevo repuesto</h4><input id="ps" placeholder="SKU (A-Z, 0-9, -)"><input id="pn" placeholder="Nombre"><input id="py" placeholder="Sistema (ej. Frenos)"><select id="pc"><option value="mantenimiento">Mantenimiento</option><option value="garantia">Garantía</option></select>
   <input id="pk" placeholder="Costo unitario COP"><input id="pm" placeholder="Garantía (meses)"><input id="pg" placeholder="Garantía (km)"><br><label>Vehículos compatibles</label> ${veh.map((v) => `<label><input type="checkbox" class="pv" value="${v.id}"> ${esc(v.model)}</label>`).join(' ')}<br><br><button id="pa">Crear repuesto</button><div class="msg err" id="pe"></div></div>` : ''}</div>`;
  for (const id of ['rv', 'rcat', 'rlo']) $('#' + id).onchange = rep; $('#rqq').onchange = rep;
  if (!canW) return;
  $('#pa').onclick = async () => { try { await A('/parts', { method: 'POST', body: { sku: $('#ps').value, name: $('#pn').value, system: $('#py').value, category: $('#pc').value, unitCost: Number($('#pk').value) || 0,
    warrantyMonths: Number($('#pm').value) || null, warrantyKm: Number($('#pg').value) || null, vehicleIds: [...document.querySelectorAll('.pv:checked')].map((c) => Number(c.value)) } }); rep(); } catch (e) { $('#pe').textContent = e.message; } };
  document.querySelectorAll('[data-st]').forEach((b) => b.onclick = () => {
    $('#rp').innerHTML = `<div class="card"><h4>Movimiento de stock</h4><select id="sc">${cts.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
    <select id="sr"><option value="entrada">Entrada (+)</option><option value="ajuste">Ajuste (±)</option><option value="baja">Baja (−)</option></select><input id="sd" placeholder="Cantidad (con signo en ajuste/baja)"><input id="sn" placeholder="Justificación (obligatoria salvo entrada)">
    <button id="sg">Registrar</button> <span class="small">Trasladar a:</span> <select id="tc">${cts.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select><input id="tq" placeholder="Cant."><button class="ghost" id="tg">Trasladar</button>
    <span class="small">Mínimo:</span><input id="mn" placeholder="Mín."><button class="ghost" id="mg">Fijar mínimo</button><div class="msg err" id="se"></div></div>`;
    const run = async (path, method, body) => { try { await A(`/parts/${b.dataset.st}${path}`, { method, body }); rep(); } catch (e) { $('#se').textContent = e.message; } };
    $('#sg').onclick = () => run('/stock', 'POST', { centerId: Number($('#sc').value), reason: $('#sr').value, delta: Number($('#sd').value), note: $('#sn').value });
    $('#tg').onclick = () => run('/transfer', 'POST', { fromCenterId: Number($('#sc').value), toCenterId: Number($('#tc').value), qty: Number($('#tq').value) });
    $('#mg').onclick = () => run('/stock-settings', 'PUT', { centerId: Number($('#sc').value), minQty: Number($('#mn').value) });
  });
  document.querySelectorAll('[data-mv]').forEach((b) => b.onclick = async () => { const m = await A(`/parts/${b.dataset.mv}/movements`);
    $('#rp').innerHTML = `<div class="card"><h4>Historial</h4><table><thead><tr><th>Fecha</th><th>Centro</th><th>Δ</th><th>Motivo</th><th>Ref.</th><th>Usuario</th><th>Nota</th></tr></thead><tbody>${m.map((x) => `<tr><td>${esc(x.created_at)}</td><td>${esc(x.center)}</td><td>${x.delta}</td><td>${esc(x.reason)}</td><td>${esc(x.ref || '')}</td><td class="small">${esc(x.user_email)}</td><td class="small">${esc(x.note || '')}</td></tr>`).join('')}</tbody></table></div>`; });
}

async function kb() {
  const me = await api('/api/auth/me', { headers: H() }), canW = ['admin', 'servicio'].includes(me.role);
  const [types, docs, veh] = await Promise.all([A('/kb/types'), A('/kb/docs?active=all'), api('/api/vehicles')]);
  $('#t-kb').innerHTML = `<div class="two"><div class="card"><h3>Documentos indexados (RAG)</h3><p class="small">Fuente de conocimiento del asistente. Cada carga crea una versión nueva y retira la anterior del mismo título/vehículo/contrato.</p>
   <table><thead><tr><th>Documento</th><th>Tipo</th><th>Alcance</th><th>Versión</th><th>Frag.</th><th></th></tr></thead><tbody>${docs.map((d) => `<tr class="${d.active ? '' : 'small'}"><td>${esc(d.title)}</td><td class="small">${esc(d.typeLabel)}</td>
    <td class="small">${esc(d.vehicle || 'Todos los modelos')}${d.contract_id ? ` · contrato #${d.contract_id}` : ''}<br>${d.audience === 'servicio' ? 'solo Centro de servicio' : d.audience === 'contrato' ? 'conductor del contrato' : 'conductor y personal'}</td>
    <td class="small">${esc(d.version)}${d.active ? '' : ' (retirado)'}</td><td>${d.chunks}</td><td>${canW && d.active ? `<button class="ghost" data-kd="${d.id}">Retirar</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="small">Sin documentos.</td></tr>'}</tbody></table>
   ${canW ? '<button class="ghost" id="ksync">Indexar actas de mantenimiento existentes</button> ' : ''}<span class="small" id="kmsg"></span></div>
  <div><div class="card"><h3>Probar el asistente</h3><select id="qv"><option value="">Todos los modelos</option>${veh.map((v) => `<option value="${v.id}">${esc(v.model)}</option>`).join('')}</select><input id="qq" placeholder="Pregunta"><button id="qg">Consultar</button><div id="qa"></div></div>
  ${canW ? `<div class="card" style="margin-top:14px"><h3>Cargar documento</h3><select id="kt">${types.map((t) => `<option value="${t.id}">${esc(t.label)}${t.legal ? ' (admin)' : ''}</option>`).join('')}</select><input id="kti" placeholder="Título (ej. Manual de taller Nammi 2025)">
   <select id="kv"><option value="">Todos los modelos</option>${veh.map((v) => `<option value="${v.id}">${esc(v.model)}</option>`).join('')}</select><input id="kc" placeholder="Contrato # (solo actas)"><input id="kn" placeholder="Versión (ej. 2025-1)">
   <label>Archivo PDF / TXT / Markdown</label><input id="kf" type="file" accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"><label>…o pega el texto</label><textarea id="kx" rows="4"></textarea><br><br><button id="ku">Cargar e indexar</button><div class="msg err" id="ke"></div></div>` : ''}</div></div>`;
  $('#qg').onclick = async () => { try { const r = await A('/kb/ask', { method: 'POST', body: { question: $('#qq').value, vehicleId: $('#qv').value || undefined } });
    $('#qa').innerHTML = `<p class="small">Modo: ${r.mode === 'ia' ? 'IA con fuentes' : 'solo recuperación (sin LLM configurado)'}</p>${r.answer ? `<p>${esc(r.answer)}</p>` : ''}${r.message ? `<p class="small">${esc(r.message)}</p>` : ''}${r.sources.map((x) => `<div class="row"><span><b>[${x.n}] ${esc(x.title)}</b> <span class="small">${esc(x.typeLabel)} · v${esc(x.version)}${x.page ? ' · pág. ' + x.page : ''}${x.heading ? ' · ' + esc(x.heading) : ''}</span><br><span class="small">${esc(x.snippet)}</span></span></div>`).join('')}`; }
    catch (e) { $('#qa').innerHTML = `<div class="msg err">${esc(e.message)}</div>`; } };
  if (!canW) return;
  $('#ku').onclick = async () => { try {
    const fd = new FormData(); fd.append('type', $('#kt').value); fd.append('title', $('#kti').value); fd.append('version', $('#kn').value || '1');
    if ($('#kv').value) fd.append('vehicleId', $('#kv').value); if ($('#kc').value) fd.append('contractId', $('#kc').value);
    if ($('#kf').files[0]) fd.append('file', $('#kf').files[0]); else fd.append('text', $('#kx').value);
    const r = await fetch('/api/admin/kb/docs', { method: 'POST', headers: H(), body: fd }), j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'No se pudo cargar'); kb(); } catch (e) { $('#ke').textContent = e.message; } };
  document.querySelectorAll('[data-kd]').forEach((b) => b.onclick = async () => { if (!confirm('¿Retirar este documento del asistente?')) return; try { await A(`/kb/docs/${b.dataset.kd}`, { method: 'DELETE' }); kb(); } catch (e) { $('#kmsg').textContent = e.message; } });
  $('#ksync').onclick = async () => { try { const r = await A('/kb/sync-acts', { method: 'POST' }); $('#kmsg').textContent = `Actas indexadas: ${r.indexed}`; kb(); } catch (e) { $('#kmsg').textContent = e.message; } };
}

async function cont() {
  const v = $('#cv')?.value || 'tb', today = new Date().toISOString().slice(0, 10), from = $('#cf')?.value || today.slice(0, 8) + '01', to = $('#ct')?.value || today;
  const q = `from=${from}&to=${to}`, N = (n) => money(n || 0);
  let body = '';
  if (v === 'tb') { const t = await A(`/accounting/trial-balance?${q}`); body = `<table><thead><tr><th>Cuenta</th><th>Saldo inicial</th><th>Débito</th><th>Crédito</th><th>Saldo final</th></tr></thead><tbody>${t.rows.map((x) => `<tr><td>${x.code} · ${esc(x.name)}</td><td>${N(x.opening)}</td><td>${N(x.debit)}</td><td>${N(x.credit)}</td><td><b>${N(x.closing)}</b></td></tr>`).join('')}<tr><td><b>Totales</b></td><td>${N(t.totals.opening)}</td><td><b>${N(t.totals.debit)}</b></td><td><b>${N(t.totals.credit)}</b></td><td>${N(t.totals.closing)}</td></tr></tbody></table>`; }
  if (v === 'jr') { const j = await A(`/accounting/journal?${q}&limit=200`); body = j.map((x) => `<div class="card" style="margin-bottom:8px"><b>#${x.id} · ${x.entry_date}</b> <span class="small">${esc(x.source)} · ${esc(x.description)}</span>${x.source !== 'reverso' && x.source !== 'ledger' && x.source !== 'inventario' ? ` <button class="ghost" data-rv="${x.id}">Reversar</button>` : ''}${x.lines.map((l) => `<div class="row small"><span>${l.account} ${esc(l.account_name)}</span><b>${l.debit ? N(l.debit) : ''}${l.credit ? ' → ' + N(l.credit) : ''}</b></div>`).join('')}</div>`).join('') || '<p class="small">Sin asientos.</p>'; }
  if (v === 'ag') { const a = await A('/accounting/aging'); body = `<table><thead><tr><th>Contrato</th><th>Conductor</th><th>Placa</th><th>Al día</th><th>1–30</th><th>31–60</th><th>61–90</th><th>&gt;90</th><th>Total</th></tr></thead><tbody>${a.rows.map((x) => `<tr><td>${x.contractId}</td><td>${esc(x.holder)}</td><td>${esc(x.plate)}</td><td>${N(x.al_dia)}</td><td>${N(x.d1_30)}</td><td>${N(x.d31_60)}</td><td>${N(x.d61_90)}</td><td>${N(x.d90_mas)}</td><td><b>${N(x.total)}</b></td></tr>`).join('')}<tr><td colspan="3"><b>Total cartera vencida</b></td><td>${N(a.totals.al_dia)}</td><td>${N(a.totals.d1_30)}</td><td>${N(a.totals.d31_60)}</td><td>${N(a.totals.d61_90)}</td><td>${N(a.totals.d90_mas)}</td><td><b>${N(a.totals.total)}</b></td></tr></tbody></table>`; }
  if (v === 'rc') { const r = await A('/accounting/reconciliation'); body = `<div class="card"><h4>Recaudo</h4><div class="row"><span>Pagos aprobados</span><b>${N(r.recaudo.pagosAprobados)}</b></div><div class="row"><span>Banco contable (111005)</span><b>${N(r.recaudo.bancoContable)}</b></div><div class="row"><span>Diferencia</span><b class="${r.recaudo.diferencia ? 'neg' : ''}">${N(r.recaudo.diferencia)}</b></div>
    <h4>Inventario de repuestos</h4><div class="row"><span>Existencias valoradas</span><b>${N(r.inventario.existenciasValoradas)}</b></div><div class="row"><span>Saldo contable (143505)</span><b>${N(r.inventario.saldoContable)}</b></div><div class="row"><span>Diferencia</span><b class="${r.inventario.diferencia ? 'neg' : ''}">${N(r.inventario.diferencia)}</b></div><p class="small">${esc(r.inventario.nota)}</p></div>`; }
  if (v === 'pd') { const [p, ac] = await Promise.all([A('/accounting/periods'), A('/accounting/accounts')]); body = `<div class="two"><div class="card"><h4>Periodos</h4>${p.map((x) => `<div class="row"><span>${x.period}</span><b>${x.status}</b></div>`).join('') || '<p class="small">Todos abiertos.</p>'}<input id="pp" placeholder="AAAA-MM" value="${today.slice(0, 7)}"> <button id="pc">Cerrar periodo</button> <button class="ghost" id="po">Reabrir (admin)</button><div class="msg err" id="pm"></div></div>
    <div class="card"><h4>Asiento manual</h4><input id="ed" type="date" value="${today}"><input id="es" placeholder="Descripción"><label>Líneas (una por línea: «cuenta|débito|crédito»)</label><textarea id="el" rows="4" placeholder="111005|100000|&#10;413595||100000"></textarea><button id="ea">Registrar</button><div class="msg err" id="em"></div>
    <p class="small">Plan de cuentas referencial (validar con el contador): ${ac.map((x) => x.code).join(', ')}</p></div></div>`; }
  $('#t-cont').innerHTML = `<div style="padding:0 5vw"><h3>Contabilidad</h3><p class="small">Asientos generados automáticamente desde el estado de cuenta, los pagos y el inventario. Plan de cuentas, IVA y tratamiento de la opción de compra: referenciales hasta validación del contador.</p>
    <select id="cv"><option value="tb">Balance de prueba</option><option value="jr">Libro diario</option><option value="ag">Cartera por edad</option><option value="rc">Conciliaciones</option><option value="pd">Periodos y asientos</option></select>
    <input id="cf" type="date" value="${from}"><input id="ct" type="date" value="${to}"> <button id="cg">Ver</button> <button class="ghost" id="cx">Exportar libro diario (CSV)</button> <button class="ghost" id="cs">Contabilizar pendientes</button> <span class="small" id="cmsg"></span>
    <div id="cb" style="margin-top:12px">${body}</div></div>`;
  $('#cv').value = v; $('#cg').onclick = cont;
  $('#cs').onclick = async () => { const r = await A('/accounting/sync', { method: 'POST' }); $('#cmsg').textContent = `Asientos nuevos: ${r.posted} · bloqueados por periodo cerrado: ${r.blocked}`; };
  $('#cx').onclick = async () => { const r = await fetch(`/api/admin/accounting/export/journal.csv?${q}`, { headers: H() }); const u = URL.createObjectURL(await r.blob()); const a = document.createElement('a'); a.href = u; a.download = 'libro-diario.csv'; a.click(); URL.revokeObjectURL(u); };
  document.querySelectorAll('[data-rv]').forEach((b) => b.onclick = async () => { if (!confirm('¿Reversar este asiento?')) return; try { await A(`/accounting/entries/${b.dataset.rv}/reverse`, { method: 'POST', body: {} }); cont(); } catch (e) { $('#cmsg').textContent = e.message; } });
  if (v === 'pd') {
    $('#pc').onclick = async () => { try { await A(`/accounting/periods/${$('#pp').value}/close`, { method: 'POST' }); cont(); } catch (e) { $('#pm').textContent = e.message; } };
    $('#po').onclick = async () => { const reason = prompt('Motivo de la reapertura:'); if (!reason) return; try { await A(`/accounting/periods/${$('#pp').value}/reopen`, { method: 'POST', body: { reason } }); cont(); } catch (e) { $('#pm').textContent = e.message; } };
    $('#ea').onclick = async () => { try { const lines = $('#el').value.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x.length === 3).map(([account, debit, credit]) => ({ account, debit: Number(debit) || 0, credit: Number(credit) || 0 }));
      await A('/accounting/entries', { method: 'POST', body: { date: $('#ed').value, description: $('#es').value, lines } }); $('#em').textContent = 'Asiento registrado'; } catch (e) { $('#em').textContent = e.message; } };
  }
}

async function insp() {
  const u = await A('/units');
  $('#t-insp').innerHTML = `<div style="padding:0 5vw"><label>Unidad</label><select id="iu"><option value="">Selecciona…</option>${u.map((x) => `<option value="${x.id}">${esc(x.plate)} · ${esc(x.model)}</option>`).join('')}</select></div><div id="ig" style="padding:5vw"></div>`;
  $('#iu').onchange = async () => {
    if (!$('#iu').value) return;
    const l = await A(`/units/${$('#iu').value}/inspections`);
    $('#ig').innerHTML = l.map((i) => `<div class="card" style="margin-bottom:14px"><h4>${i.kind.toUpperCase()} #${i.id} ${pill(i.status)} · ${esc(i.created_at)} · ${esc(i.inspector)} · ${i.odometer ?? '—'} km</h4><div class="thumbs">${i.slots.map((s) => s.media
      ? `<figure>${s.type === 'video' ? `<video src="${s.media.url}" controls preload="none"></video>` : `<a href="${s.media.url}" target="_blank"><img loading="lazy" src="${s.media.url}"></a>`}<figcaption>${esc(s.label)}</figcaption></figure>` : `<figure><div class="small neg">Falta: ${esc(s.label)}</div></figure>`).join('')}</div></div>`).join('') || '<p class="small">Sin inspecciones.</p>';
  };
}

async function users() {
  const [u, cts] = await Promise.all([A('/users'), A('/service-centers')]);
  $('#t-users').innerHTML = `<div class="two"><div class="card"><h3>Usuarios</h3><table><thead><tr><th>Correo</th><th>Rol</th><th>Centro</th><th>Estado</th><th></th></tr></thead><tbody>${u.map((x) => `<tr><td>${esc(x.email)}<br><span class="small">${esc(x.name)}</span></td><td>${esc(x.role)}</td><td class="small">${esc(x.center || '—')}</td><td>${x.active ? pill('sin_hallazgos').replace('sin_hallazgos', 'activo') : pill('error').replace('error', 'inactivo')}</td>
  <td><button class="ghost" data-tg="${x.id}" data-a="${x.active}">${x.active ? 'Desactivar' : 'Activar'}</button> <button class="ghost" data-pw="${x.id}">Nueva clave</button></td></tr>`).join('')}</tbody></table><div class="msg err" id="um"></div></div>
  <div class="card"><h3>Nuevo usuario</h3><label>Correo</label><input id="ne"><label>Nombre</label><input id="nn"><label>Rol</label><select id="nr"><option>analista</option><option>servicio</option><option>inspector</option><option>contador</option><option>gerente</option><option>admin</option></select>
  <label>Centro de servicio (solo rol servicio; opcional)</label><select id="nc"><option value="">Todos</option>${cts.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
  <label>Contraseña (≥12, letras y números)</label><input id="np" type="password"><br><br><button id="nu">Crear</button></div></div>`;
  $('#nu').onclick = async () => { try { await A('/users', { method: 'POST', body: { email: $('#ne').value, name: $('#nn').value, role: $('#nr').value, centerId: $('#nc').value ? Number($('#nc').value) : null, password: $('#np').value } }); users(); } catch (e) { $('#um').textContent = e.message; } };
  document.querySelectorAll('[data-tg]').forEach((b) => b.onclick = async () => { try { await A(`/users/${b.dataset.tg}`, { method: 'PATCH', body: { active: b.dataset.a !== '1' } }); users(); } catch (e) { $('#um').textContent = e.message; } });
  document.querySelectorAll('[data-pw]').forEach((b) => b.onclick = async () => { const p = prompt('Nueva contraseña (≥12, letras y números):'); if (!p) return; try { await A(`/users/${b.dataset.pw}`, { method: 'PATCH', body: { password: p } }); alert('Contraseña actualizada y sesiones cerradas'); } catch (e) { $('#um').textContent = e.message; } });
}

async function audit() {
  const l = await A('/audit?limit=300');
  $('#t-audit').innerHTML = `<div style="padding:0 5vw"><button class="ghost" id="ret">Ejecutar política de retención ahora</button> <span class="small" id="rm"></span></div><table><thead><tr><th>Fecha (UTC)</th><th>Usuario</th><th>Acción</th><th>Entidad</th><th>Detalle</th><th>IP</th></tr></thead><tbody>${l.map((x) => `<tr><td>${esc(x.at)}</td><td>${esc(x.user_email)}</td><td>${esc(x.action)}</td><td>${esc(x.entity)} ${esc(x.entity_id)}</td><td class="small">${esc(x.detail)}</td><td class="small">${esc(x.ip)}</td></tr>`).join('')}</tbody></table>`;
  $('#ret').onclick = async () => { const r = await A('/retention/run', { method: 'POST' }); $('#rm').textContent = `Borradores eliminados: ${r.drafts} · Rechazadas anonimizadas: ${r.rejected}`; };
}

const pre = (o) => `<pre class="small" style="white-space:pre-wrap">${esc(JSON.stringify(o, null, 1))}</pre>`;
const bt = (t, a = '') => `<button class="ghost" ${a}>${t}</button>`;

async function cart() {
  const [p, ac] = await Promise.all([A('/management/portfolio'), A('/management/actions?status=abierta')]), k = p.kpis, T = $('#t-cart');
  T.innerHTML = `<div style="padding:0 5vw"><h3>Cartera vencida</h3><div class="two"><div><div class="row"><span>Cartera vencida</span><b>${money(k.overdueTotal)}</b></div><div class="row"><span>Conductores en mora</span><b>${k.driversInArrears} de ${k.activeContracts} (${(k.arrearsRate * 100).toFixed(1)}%)</b></div><div class="row"><span>Recaudo / facturado</span><b>${(k.collectionRate * 100).toFixed(1)}%</b></div></div>
  <div>${p.stages.map((s) => `<div class="row"><span>${esc(s.label)}</span><b>${p.byStage[s.id].drivers} · ${money(p.byStage[s.id].amount)}</b></div>`).join('')}</div></div>
  <table><thead><tr><th>Conductor</th><th>Placa</th><th>Vencido</th><th>Días</th><th>Etapa</th><th>Último pago</th><th>Acc. abiertas</th><th></th></tr></thead><tbody>${p.rows.map((r) => `<tr><td>${esc(r.holder)}<br><span class="small">${esc(r.phone || '')}</span></td><td>${esc(r.plate)}</td><td>${money(r.overdue)}</td><td>${r.overdueDays}</td><td>${pill(r.stageLabel)}</td><td>${r.lastPayment ? `${r.lastPayment.date} · ${money(r.lastPayment.amount)}` : '—'}</td><td>${r.openActions}</td><td>${bt('Acciones', `data-d="${r.contractId}"`)}</td></tr>`).join('')}</tbody></table><div id="cd"></div>
  <p class="small">Acciones abiertas: ${ac.length}. Playbook referencial: validar con asesoría jurídica (Ley 2300 de 2023 sobre contacto de cobro; Ley 1581 de 2012).</p></div>`;
  T.querySelectorAll('[data-d]').forEach((b) => b.onclick = async () => {
    const d = await A(`/management/drivers/${b.dataset.d}`), id = b.dataset.d;
    $('#cd').innerHTML = `<div class="card"><h4>${esc(d.contract.full_name)} · ${esc(d.contract.plate)} · acciones sugeridas por parte</h4>${d.suggested.map((s) => `<div class="row"><span><b>${esc(s.label)}</b><br>${s.actions.map((a) => `<span class="small">• ${esc(a)} <a href="#" data-reg="${s.party}" data-type="${esc(a)}">registrar</a></span>`).join('<br>')}</span></div>`).join('')}
    <h4>Seguimiento</h4>${d.actions.map((a) => `<div class="row"><span>${esc(a.party)} · ${esc(a.type)} ${pill(a.status)}</span>${a.status === 'abierta' ? bt('Cerrar', `data-done="${a.id}"`) : ''}</div>`).join('') || '<p class="small">Sin acciones.</p>'}</div>`;
    $('#cd').querySelectorAll('[data-reg]').forEach((a) => a.onclick = async (e) => { e.preventDefault(); await A('/management/actions', { method: 'POST', body: { contractId: Number(id), party: a.dataset.reg, type: a.dataset.type } }); cart(); });
    $('#cd').querySelectorAll('[data-done]').forEach((x) => x.onclick = async () => { await A(`/management/actions/${x.dataset.done}`, { method: 'PATCH', body: { status: 'hecha' } }); cart(); });
  });
}

async function pred() {
  const mode = $('#pmode')?.value || 'taller_aliado', hz = Number($('#phz')?.value) || 60;
  const [fl, fc] = await Promise.all([A('/predictive/fleet'), A(`/predictive/forecast?horizon=${hz}&mode=${mode}`)]), T = $('#t-pred'), mgmt = ['admin', 'gerente', 'analista'].includes(window.__role);
  T.innerHTML = `<div style="padding:0 5vw"><h3>Mantenimiento predictivo y repuestos justo a tiempo</h3>
  <p class="small">Modelo heurístico y explicable: el vencimiento es lo primero entre la fecha del plan y el kilometraje proyectado con el ritmo de uso real (telemetría), ajustado por el desgaste que implica la forma de conducir. Solo conductores con la autorización firmada. Pedidos al marketplace por VIN.</p>
  <div class="card"><label>Entrega</label><select id="pmode"><option value="taller_aliado" ${mode === 'taller_aliado' ? 'selected' : ''}>Taller aliado</option><option value="domicilio" ${mode === 'domicilio' ? 'selected' : ''}>Domicilio del conductor</option></select>
   <label>Horizonte (días)</label><input id="phz" type="number" value="${hz}" min="1" max="180"> ${bt('Actualizar', 'id="pgo"')} ${mgmt ? bt('Simular pedidos automáticos', 'id="pdry"') + ' ' + bt('Crear pedidos automáticos', 'id="pauto"') : ''} <span class="small" id="pm"></span></div>
  <div class="card"><h4>Número OEM por VIN</h4><input id="ovin" placeholder="VIN (17 caracteres)"> ${bt('Consultar', 'id="ovg"')} <input type="file" id="ocsv" accept=".csv,text/csv"> ${bt('Importar CSV de OEM', 'id="ocg"')} <span class="small">CSV: sku;vehiculo;oem;marca;alternos;anio_desde;anio_hasta;verificado</span><div id="ores" class="small"></div></div>
  <h4>Flota</h4><table><thead><tr><th>Placa / VIN</th><th>Autorización</th><th>km/día</th>${mgmt ? '<th>Conducción</th>' : ''}<th>Próximo servicio</th></tr></thead><tbody>${fl.map((x) => `<tr><td>${esc(x.plate)}<br><span class="small">${esc(x.vin)}</span></td><td>${pill(x.authorized ? 'sin_hallazgos' : 'pendiente')}</td><td>${x.kmPerDay} <span class="small">(${esc(x.confidence)})</span></td>
   ${mgmt ? `<td>${x.driving?.score == null ? '—' : `${x.driving.score} · ${esc(x.driving.level)}`}</td>` : ''}<td>${x.nextServices[0] ? `${esc(x.nextServices[0].name)}<br><span class="small">${x.nextServices[0].dueDate} (${x.nextServices[0].dueBy})</span>` : '—'}</td></tr>`).join('')}</tbody></table>
  <h4>Pronóstico de repuestos (${fc.toOrder} por pedir)</h4><table><thead><tr><th>VIN</th><th>Servicio</th><th>Repuesto / OEM</th><th>Stock / en camino</th><th>Faltan</th><th>Pedir antes de</th><th>Destino</th><th></th></tr></thead><tbody>${fc.items.map((x) => `<tr><td class="small">${esc(x.vin)}</td><td>${esc(x.service)}<br><span class="small">${x.dueDate}</span></td><td>${esc(x.part)}<br><span class="small">${esc(x.sku)}</span><br>${x.oem ? `<span class="small mono">OEM ${esc(x.oem)}</span>` : pill('sin OEM')}</td><td>${x.stock} / ${x.inbound}</td><td>${x.shortfall}</td><td>${x.orderBy}</td><td class="small">${esc(x.delivery.center || x.delivery.address)}</td>
   <td>${x.order ? pill(x.order.status) : x.shortfall > 0 && x.orderable ? bt('Pedir', `data-po='${esc(JSON.stringify({ contractId: x.contractId, partId: x.partId, qty: x.shortfall, mode, centerId: x.delivery.centerId, neededBy: x.dueDate, forecastKey: x.key }))}'`) : ''}</td></tr>`).join('') || '<tr><td colspan="8">Sin servicios próximos con autorización firmada</td></tr>'}</tbody></table></div>`;
  $('#pgo').onclick = pred;
  $('#ovg').onclick = async () => { try { const f = await A(`/vin/${encodeURIComponent($('#ovin').value.trim())}`); $('#ores').innerHTML = `${esc(f.unit.brand)} ${esc(f.unit.model)} · ${esc(f.unit.plate)} · año modelo ${f.decoded.modelYear ?? '?'} · dígito de control ${esc(f.decoded.checkDigit)} · cobertura OEM ${f.coverage.withOem}/${f.coverage.total}<br>${f.parts.map((p) => `${esc(p.name)}: ${p.oem ? `<b>${esc(p.oem)}</b>${p.verified ? ' ✔' : ''}` : 'sin OEM'}`).join('<br>')}`; } catch (e) { $('#ores').textContent = e.message; } };
  $('#ocg').onclick = async () => { const f = $('#ocsv').files[0]; if (!f) { $('#ores').textContent = 'Selecciona el CSV'; return; } const fd = new FormData(); fd.append('file', f);
    try { const r = await fetch('/api/admin/oem/import', { method: 'POST', headers: H(), body: fd }), b = await r.json(); if (!r.ok) throw new Error(b.error); $('#ores').textContent = `Creados ${b.created} · actualizados ${b.updated} · errores ${b.errors.length}${b.errors.length ? ': ' + b.errors.slice(0, 5).map((e) => `línea ${e.line} ${e.error}`).join('; ') : ''}`; } catch (e) { $('#ores').textContent = e.message; } };
  T.querySelectorAll('[data-po]').forEach((b) => b.onclick = async () => { try { await A('/predictive/orders', { method: 'POST', body: JSON.parse(b.dataset.po) }); pred(); } catch (e) { $('#pm').textContent = e.message; } });
  if ($('#pdry')) { $('#pdry').onclick = async () => { const r = await A('/predictive/auto-orders', { method: 'POST', body: { horizon: hz, mode, marginDays: 7, dryRun: true } }); $('#pm').textContent = `${r.count} pedidos se crearían`; };
    $('#pauto').onclick = async () => { try { const r = await A('/predictive/auto-orders', { method: 'POST', body: { horizon: hz, mode, marginDays: 7 } }); $('#pm').textContent = `Creados ${r.created.length} · fallidos ${r.failed.length}`; pred(); } catch (e) { $('#pm').textContent = e.message; } }; }
}

async function conc() {
  const [runs, sm, au] = await Promise.all([A('/reconciliation/runs'), A('/reconciliation/summary'), A('/reconciliation/audit')]), T = $('#t-conc');
  T.innerHTML = `<div style="padding:0 5vw"><h3>Conciliación y auditoría de pagos</h3>
  <div class="card"><h4>Cargar reporte de transacciones Wompi (CSV)</h4><input type="file" id="cf2" accept=".csv,text/csv"> <input type="date" id="cfr"> <input type="date" id="cto"> <button id="cgo">Conciliar</button> ${bt('Consultar pendientes en Wompi', 'id="crf"')} <span class="small" id="cm"></span></div>
  <div class="card"><h4>Auditoría de integridad ${pill(au.ok ? 'sin_hallazgos' : 'con_hallazgos')}</h4>${au.findings.map((f) => `<div class="row"><span>${esc(f.code)} · ${esc(f.severity)}</span><b>${f.count}</b></div>`).join('') || '<p class="small">Pagos, abonos y estado de cuenta consistentes.</p>'}</div>
  <h4>Corridas</h4><table><thead><tr><th>#</th><th>Fecha</th><th>Resumen</th><th>Abiertas</th><th></th></tr></thead><tbody>${runs.map((r) => `<tr><td>${r.id}</td><td>${esc(r.created_at)}</td><td class="small">${Object.entries(r.summary).map(([k, v]) => `${k}: ${v}`).join(' · ')}</td><td>${r.open}</td><td>${bt('Ver', `data-r="${r.id}"`)}</td></tr>`).join('')}</tbody></table><div id="cr"></div></div>`;
  $('#cgo').onclick = async () => { const f = $('#cf2').files[0]; if (!f) { $('#cm').textContent = 'Selecciona el CSV'; return; } const fd = new FormData(); fd.append('file', f); if ($('#cfr').value) fd.append('from', $('#cfr').value); if ($('#cto').value) fd.append('to', $('#cto').value);
    try { const r = await fetch('/api/admin/reconciliation/runs', { method: 'POST', headers: H(), body: fd }); const b = await r.json(); if (!r.ok) throw new Error(b.error); conc(); } catch (e) { $('#cm').textContent = e.message; } };
  $('#crf').onclick = async () => { try { const r = await A('/reconciliation/refresh-pending', { method: 'POST' }); $('#cm').textContent = `Consultados ${r.checked} · aprobados ${r.approved}`; } catch (e) { $('#cm').textContent = e.message; } };
  T.querySelectorAll('[data-r]').forEach((b) => b.onclick = async () => {
    const d = await A(`/reconciliation/runs/${b.dataset.r}?open=1`);
    $('#cr').innerHTML = `<table><thead><tr><th>Referencia</th><th>Estado</th><th>Gravedad</th><th>Sistema</th><th>Wompi</th><th>Resolver</th></tr></thead><tbody>${d.items.map((i) => `<tr><td>${esc(i.reference)}</td><td>${pill(i.status)}</td><td>${esc(i.severity)}</td><td>${i.our_amount == null ? '—' : money(i.our_amount)}</td><td>${i.their_amount == null ? '—' : money(i.their_amount)}</td>
      <td><select data-res="${i.id}"><option>acreditar</option><option>ajuste_documentado</option><option>descartar</option></select><input data-note="${i.id}" placeholder="Nota (mín. 5)"> ${bt('OK', `data-ok="${i.id}"`)}</td></tr>`).join('')}</tbody></table>`;
    $('#cr').querySelectorAll('[data-ok]').forEach((x) => x.onclick = async () => { const id = x.dataset.ok; try { await A(`/reconciliation/items/${id}/resolve`, { method: 'POST', body: { resolution: $('#cr').querySelector(`[data-res="${id}"]`).value, note: $('#cr').querySelector(`[data-note="${id}"]`).value } }); conc(); } catch (e) { alert(e.message); } });
  });
}

async function integ() {
  const [st, ev, keys, un] = await Promise.all([A('/integrations/status'), A('/integrations/events?limit=50'), A('/integrations/keys').catch(() => []), A('/telemetry/units')]), T = $('#t-integ');
  T.innerHTML = `<div style="padding:0 5vw"><h3>Integraciones</h3><table><thead><tr><th>Proveedor</th><th>Configurado</th><th>Último evento</th></tr></thead><tbody>${st.map((s) => `<tr><td>${esc(s.name || s.id)}<br><span class="small">${esc(s.needs || '')}</span></td><td>${pill(s.configured ? 'sin_hallazgos' : 'pendiente')} <span class="small">${esc(s.mode || '')}</span></td><td class="small">${s.last ? `${esc(s.last.created_at)} · ${esc(s.last.kind)} · ${esc(s.last.status)}` : '—'}</td></tr>`).join('')}</tbody></table>
  <h4>Claves de API (/api/v1, documentación en /api/v1/openapi.json)</h4>${keys.map((k) => `<div class="row"><span>${esc(k.name)} · ${esc(k.scopes.join(','))} · ${esc(k.prefix)}…</span>${k.active ? bt('Revocar', `data-rk="${k.id}"`) : pill('revocada')}</div>`).join('')}
  <input id="kn" placeholder="Nombre"><select id="ks"><option>telemetry</option><option>marketplace</option><option>checks</option><option>read</option><option>income</option></select> ${bt('Crear clave', 'id="kc"')} <span class="small" id="km"></span>
  <h4>Telemetría</h4><table><thead><tr><th>Placa</th><th>Último reporte</th><th>SOC</th><th>Odómetro</th><th>Fallas</th></tr></thead><tbody>${un.map((u) => `<tr><td>${esc(u.plate)}</td><td>${esc(u.ts || '—')}</td><td>${u.soc ?? '—'}</td><td>${u.odometer ?? '—'}</td><td>${esc((u.faults || []).join(', '))}</td></tr>`).join('')}</tbody></table>
  <h4>Bitácora</h4><table><thead><tr><th>Fecha</th><th>Proveedor</th><th>Dir.</th><th>Tipo</th><th>Estado</th><th>Ref.</th></tr></thead><tbody>${ev.map((e) => `<tr><td>${esc(e.created_at)}</td><td>${esc(e.provider)}</td><td>${esc(e.direction)}</td><td>${esc(e.kind)}</td><td>${pill(e.status)}</td><td>${esc(e.ref || '')}</td></tr>`).join('')}</tbody></table></div>`;
  $('#kc').onclick = async () => { try { const r = await A('/integrations/keys', { method: 'POST', body: { name: $('#kn').value, scopes: [$('#ks').value] } }); $('#km').textContent = `Guárdala ahora (se muestra una sola vez): ${r.key}`; } catch (e) { $('#km').textContent = e.message; } };
  T.querySelectorAll('[data-rk]').forEach((b) => b.onclick = async () => { await A(`/integrations/keys/${b.dataset.rk}`, { method: 'DELETE' }); integ(); });
}

// ---------- Crecimiento: riesgo/economía/decisión, antirrobo, notificaciones/autopago/operación, mercado/subastas/servicios ----------
const pct = (x) => (x == null ? '—' : (x * 100).toFixed(1) + ' %');
const act = (sel, root, fn) => root.querySelectorAll(sel).forEach((b) => b.onclick = async () => { try { await fn(b); } catch (e) { alert(e.message); } });
async function riesgo() {
  const T = $('#t-riesgo'), [rk, ec, dq] = await Promise.all([A('/management/risk'), A('/management/economics').catch(() => null), A('/decision/queue').catch(() => null)]), m = rk.model, gerente = ['admin', 'gerente'].includes(window.__role);
  T.innerHTML = `<div style="padding:0 5vw"><h3>Riesgo de mora</h3>
  <p class="small">Modelo ${m.calibrated ? `<b>calibrado</b> (AUC ${m.metrics.auc ?? 'n/d'} · ${m.metrics.samples} muestras)` : '<b>prior experto referencial</b> (sin calibrar: ' + esc(m.metrics.reason || '') + ')'}. Variables: ${m.features.map((f) => esc(f.label)).join('; ')}. ${esc(rk.note)}</p>
  <p>${bt('Recalcular puntajes', 'id="rs"')} ${gerente ? bt('Entrenar modelo con datos propios', 'id="rt"') : ''} <span class="small">Alto: ${rk.summary.alto} · Medio: ${rk.summary.medio} · Bajo: ${rk.summary.bajo}</span></p>
  <table><thead><tr><th>Conductor</th><th>Placa</th><th>Prob. de mora</th><th>Nivel</th><th>Factores y acción preventiva</th></tr></thead><tbody>${rk.rows.filter((r) => r.band !== 'bajo').map((r) => `<tr><td>${esc(r.holder)}</td><td>${esc(r.plate)}</td><td>${pct(r.prob)}</td><td>${pill(r.band === 'alto' ? 'con_hallazgos' : 'pendiente').replace(/>[^<]*</, `>${r.band}<`)}</td><td>${r.factors.map((f) => `${esc(f.label)} → <i>${esc(f.action)}</i>`).join('<br>')}</td></tr>`).join('') || '<tr><td colspan="5" class="small">Sin contratos en riesgo medio o alto (recalcula para actualizar).</td></tr>'}</tbody></table>
  ${ec ? `<h3>Economía de la flota (referencial)</h3><div class="two"><div><div class="row"><span>Contratos</span><b>${ec.contracts}</b></div><div class="row"><span>Costo de adquisición (supuesto ${pct(ec.rows[0]?.assumptions.unitCostRatio)} del precio)</span><b>${money(ec.totals.acquisitionCost)}</b></div><div class="row"><span>Recaudado</span><b>${money(ec.totals.received)}</b></div></div>
  <div><div class="row"><span>Por recaudar (canon)</span><b>${money(ec.totals.scheduledRemaining)}</b></div><div class="row"><span>Costo de mantenimiento asumido</span><b>${money(ec.totals.maintenanceCost)}</b></div><div class="row"><span>TIR promedio (con opción de compra)</span><b>${pct(ec.irrPurchaseAvg)}</b></div></div></div>` : ''}
  ${dq ? `<h3>Decisión asistida de solicitudes</h3><p class="small">Aprobación automática: <b>${dq.autoApprove ? 'activa' : 'desactivada'}</b> · Biometría: <b>${dq.biometric ? 'configurada' : 'sin proveedor'}</b> · Evaluadas ${dq.evaluated} · Aprobables ${dq.aprobable} · A revisión ${dq.revisionManual} · Mediana a aprobación: ${dq.medianHoursToApproval ?? '—'} h. Nunca rechaza automáticamente. ${bt('Evaluar pendientes', 'id="de"')}</p>
  <table><thead><tr><th>#</th><th>Solicitante</th><th>Motivos para revisión humana</th></tr></thead><tbody>${dq.queue.map((q) => `<tr><td>${q.id}</td><td>${esc(q.full_name)}</td><td>${(q.reasons || []).map(esc).join('<br>')}</td></tr>`).join('') || '<tr><td colspan="3" class="small">Cola vacía</td></tr>'}</tbody></table>` : ''}</div>`;
  $('#rs').onclick = async () => { await A('/management/risk/score', { method: 'POST' }); riesgo(); };
  if ($('#rt')) $('#rt').onclick = async () => { try { await A('/management/risk/train', { method: 'POST' }); await A('/management/risk/score', { method: 'POST' }); riesgo(); } catch (e) { alert(e.message); } };
  if ($('#de')) $('#de').onclick = async () => { await A('/decision/run', { method: 'POST' }); riesgo(); };
}
async function seg() {
  const T = $('#t-seg'), [al, th] = await Promise.all([A('/security/alerts'), A('/security/theft')]);
  T.innerHTML = `<div style="padding:0 5vw"><h3>Antirrobo activo</h3><p class="small">Alertas por geocerca, movimiento nocturno, fuera de zona y pérdida de señal. Solo con la autorización firmada de telemetría antirrobo. No existe inmovilización remota: la respuesta es verificación humana → denuncia → recuperación. ${bt('Buscar pérdida de señal / SoH', 'id="sc"')}</p>
  <table><thead><tr><th>Fecha</th><th>Placa</th><th>Tipo</th><th>Severidad</th><th>Detalle</th><th></th></tr></thead><tbody>${al.map((a) => `<tr><td>${esc(a.createdAt)}</td><td>${esc(a.plate)}</td><td>${esc(a.kind)}</td><td>${esc(a.severity)}</td><td class="small">${esc(JSON.stringify(a.detail))}</td><td>${bt('Atender', `data-al="${a.id}"`)} ${a.contractId ? bt('Abrir caso de hurto', `data-th="${a.contractId}"`) : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="small">Sin alertas abiertas</td></tr>'}</tbody></table>
  <h3>Casos de hurto</h3><table><thead><tr><th>#</th><th>Placa</th><th>Estado</th><th>Denuncia</th><th></th></tr></thead><tbody>${th.map((t) => `<tr><td>${t.id}</td><td>${esc(t.plate)}</td><td>${pill(t.status)}</td><td>${esc(t.reportRef || '—')}</td><td>${t.status === 'sospecha' ? bt('Registrar denuncia', `data-tr="${t.id}:reportado"`) : ''} ${t.status === 'reportado' ? bt('Marcar recuperado', `data-tr="${t.id}:recuperado"`) : ''} ${['sospecha', 'reportado'].includes(t.status) ? bt('Cerrar', `data-tr="${t.id}:cerrado"`) : ''} ${bt('Paquete de evidencia', `data-ev="${t.id}"`)}</td></tr>`).join('') || '<tr><td colspan="5" class="small">Sin casos</td></tr>'}</tbody></table><pre id="evb" class="small"></pre></div>`;
  $('#sc').onclick = async () => { const r = await A('/security/scan', { method: 'POST' }); alert(`Sin señal: ${r.sinSenal} · SoH bajo: ${r.sohBajo}`); seg(); };
  act('[data-al]', T, async (b) => { const r = prompt('Gestión realizada (mín. 5 caracteres)'); if (r) { await A(`/security/alerts/${b.dataset.al}`, { method: 'PATCH', body: { status: 'atendida', resolution: r } }); seg(); } });
  act('[data-th]', T, async (b) => { const n = prompt('Motivo de la sospecha'); if (n) { await A('/security/theft', { method: 'POST', body: { contractId: Number(b.dataset.th), notes: n } }); seg(); } });
  act('[data-tr]', T, async (b) => { const [id, st] = b.dataset.tr.split(':'), body = { status: st }; if (st === 'reportado') body.reportRef = prompt('Número de denuncia'); if (st === 'cerrado') body.note = prompt('Motivo del cierre'); await A(`/security/theft/${id}/transition`, { method: 'POST', body }); seg(); });
  act('[data-ev]', T, async (b) => { $('#evb').textContent = JSON.stringify(await A(`/security/theft/${b.dataset.ev}/evidence`), null, 1); });
}
async function noti() {
  const T = $('#t-noti'), [n, ap, jobs] = await Promise.all([A('/notifications'), A('/autopay').catch(() => []), A('/ops/jobs').catch(() => null)]), adm = window.__role === 'admin';
  T.innerHTML = `<div style="padding:0 5vw"><h3>Notificaciones al conductor</h3><p class="small">WhatsApp: <b>${n.configured.whatsapp ? 'configurado' : 'sin configurar (los mensajes quedan en cola: envío manual)'}</b> · Push: <b>${n.configured.push ? 'activo' : 'inactivo'}</b> · Cobranza solo L–V 7–19 h, sáb. 8–15 h, sin domingos ni festivos, máx. 1 por semana y canal. Hora local ahora: ${n.window.nowLocal.date} ${Math.floor(n.window.nowLocal.hour)}h.
  Estados: ${Object.entries(n.counts).map(([k, v]) => `${esc(k)} ${v}`).join(' · ') || 'sin mensajes'} ${bt('Generar y enviar ahora', 'id="nr"')}</p>
  <table><thead><tr><th>Fecha</th><th>Conductor</th><th>Canal</th><th>Tipo</th><th>Estado</th><th>Mensaje</th><th></th></tr></thead><tbody>${n.rows.slice(0, 60).map((r) => `<tr><td>${esc(r.createdAt)}</td><td>${esc(r.holder)}</td><td>${esc(r.channel)}</td><td>${esc(r.kind)}</td><td>${pill(r.status === 'enviada' ? 'aprobada' : r.status === 'error' ? 'error' : 'pendiente').replace(/>[^<]*</, `>${r.status}<`)}</td><td class="small">${esc(r.body)}</td><td>${['cola', 'error'].includes(r.status) ? bt('Marcar enviado (manual)', `data-ms="${r.id}"`) : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="small">Sin mensajes</td></tr>'}</tbody></table>
  <h3>Recaudo automático</h3><p class="small">Débito recurrente autorizado por el conductor: cobra solo lo vencido, hasta el tope autorizado; 3 reintentos y luego suspende. ${bt('Ejecutar cobros ahora', 'id="ar"')}</p>
  <table><thead><tr><th>Conductor</th><th>Placa</th><th>Medio</th><th>Tope</th><th>Estado</th><th>Fallos</th><th>Último error</th></tr></thead><tbody>${ap.map((a) => `<tr><td>${esc(a.holder)}</td><td>${esc(a.plate)}</td><td>${esc(a.card || '—')}</td><td>${money(a.maxAmount)}</td><td>${pill(a.status === 'activo' ? 'aprobada' : a.status === 'suspendido' ? 'error' : 'pendiente').replace(/>[^<]*</, `>${a.status}<`)}</td><td>${a.fails}</td><td class="small">${esc(a.lastError || '')}</td></tr>`).join('') || '<tr><td colspan="7" class="small">Sin conductores inscritos</td></tr>'}</tbody></table>
  ${jobs ? `<h3>Operación</h3><p class="small">Tareas programadas (un solo líder por bloqueo en BD). ${adm ? bt('Respaldo de la base ahora', 'id="bk"') : ''}</p><table><thead><tr><th>Tarea</th><th>Última ejecución</th><th>Estado</th><th>Ejecuciones</th><th>Errores</th><th>Detalle</th></tr></thead><tbody>${jobs.map((j) => `<tr><td>${esc(j.name)}</td><td>${esc(j.lastRunAt || '—')}</td><td>${esc(j.lastStatus || '—')}</td><td>${j.runs}</td><td>${j.errors}</td><td class="small">${esc(j.lastDetail || '')}</td></tr>`).join('')}</tbody></table>` : ''}</div>`;
  $('#nr').onclick = async () => { await A('/notifications/run', { method: 'POST' }); noti(); };
  $('#ar').onclick = async () => { const r = await A('/autopay/run', { method: 'POST' }); alert(`Cobros: ${r.charged} · aprobados ${r.approved} · pendientes ${r.pending} · fallidos ${r.failed}`); noti(); };
  if ($('#bk')) $('#bk').onclick = async () => { const r = await A('/ops/backup', { method: 'POST' }); alert(`Respaldo ${r.file} (${r.bytes} bytes)`); noti(); };
  act('[data-ms]', T, async (b) => { await A(`/notifications/${b.dataset.ms}/mark-sent`, { method: 'POST' }); noti(); });
}
async function mer() {
  const T = $('#t-mer'), [by, od, au, ld] = await Promise.all([A('/market/buyers'), A('/market/orders'), A('/auctions'), A('/services/leads')]), gerente = ['admin', 'gerente'].includes(window.__role);
  T.innerHTML = `<div style="padding:0 5vw"><h3>Marketplace abierto: compradores</h3><table><thead><tr><th>Razón social</th><th>NIT</th><th>Correo</th><th>Estado</th><th></th></tr></thead><tbody>${by.map((b) => `<tr><td>${esc(b.name)}</td><td>${esc(b.nit)}</td><td>${esc(b.email)}</td><td>${pill(b.status === 'aprobado' ? 'aprobada' : 'pendiente').replace(/>[^<]*</, `>${b.status}<`)}</td><td>${b.status !== 'aprobado' ? bt('Aprobar', `data-by="${b.id}:aprobado"`) : bt('Suspender', `data-by="${b.id}:suspendido"`)}</td></tr>`).join('') || '<tr><td colspan="5" class="small">Sin compradores</td></tr>'}</tbody></table>
  <h4>Pedidos de terceros</h4><table><thead><tr><th>Fecha</th><th>Comprador</th><th>VIN</th><th>OEM</th><th>Cant.</th><th>Estado</th><th>Pago</th></tr></thead><tbody>${od.map((o) => `<tr><td>${esc(o.createdAt)}</td><td>${esc(o.buyer)}</td><td>${esc(o.vin)}</td><td>${esc(o.oem)}</td><td>${o.qty}</td><td>${esc(o.status)}</td><td>${esc(o.paymentStatus)}</td></tr>`).join('') || '<tr><td colspan="7" class="small">Sin pedidos</td></tr>'}</tbody></table>
  <h3>Subastas de unidades recuperadas</h3><p class="small">Solo unidades sin contrato vigente; no altera la opción de compra del conductor. ${gerente ? bt('Nueva subasta', 'id="na"') + ' ' + bt('Cerrar vencidas', 'id="ca"') : ''}</p>
  <table><thead><tr><th>#</th><th>Lote</th><th>Reserva</th><th>Mejor oferta</th><th>Ofertas</th><th>Cierre</th><th>Estado</th></tr></thead><tbody>${au.map((l) => `<tr><td>${l.id}</td><td>${esc(l.title)}</td><td>${money(l.reservePrice)}</td><td>${l.topBid ? money(l.topBid) : '—'}</td><td>${l.bids}</td><td>${esc(l.closesAt.slice(0, 16))}</td><td>${esc(l.status)}${l.winner ? ` · ${esc(l.winner.bidder)}` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="small">Sin subastas</td></tr>'}</tbody></table>
  <h3>Servicios solicitados por conductores (SOAT, seguros, microcrédito)</h3><table><thead><tr><th>Fecha</th><th>Conductor</th><th>Servicio</th><th>Detalle</th><th>Estado</th><th></th></tr></thead><tbody>${ld.map((l) => `<tr><td>${esc(l.createdAt)}</td><td>${esc(l.holder)}<br><span class="small">${esc(l.phone)}</span></td><td>${esc(l.kind)}</td><td class="small">${esc(JSON.stringify(l.data))}</td><td>${esc(l.status)}</td><td>${l.status === 'solicitado' ? bt('Contactado', `data-ld="${l.id}:contactado"`) : ''} ${['solicitado', 'contactado'].includes(l.status) ? bt('Cerrar', `data-ld="${l.id}:cerrado"`) : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="small">Sin solicitudes</td></tr>'}</tbody></table></div>`;
  act('[data-by]', T, async (b) => { const [id, st] = b.dataset.by.split(':'); await A(`/market/buyers/${id}`, { method: 'PATCH', body: { status: st } }); mer(); });
  act('[data-ld]', T, async (b) => { const [id, st] = b.dataset.ld.split(':'); await A(`/services/leads/${id}`, { method: 'PATCH', body: { status: st } }); mer(); });
  if ($('#na')) $('#na').onclick = async () => { try { const u = prompt('ID de la unidad recuperada'), d = prompt('Cierre (AAAA-MM-DD HH:MM, hora UTC)'); if (u && d) { const r = await A('/auctions', { method: 'POST', body: { unitId: Number(u), closesAt: new Date(d.replace(' ', 'T') + ':00Z').toISOString() } }); alert(`Reserva sugerida ${money(r.reservePrice)} (residual estimado ${money(r.residualEstimate.value)})`); mer(); } } catch (e) { alert(e.message); } };
  if ($('#ca')) $('#ca').onclick = async () => { const r = await A('/auctions/close', { method: 'POST' }); alert(`Cerradas: ${r.closed}`); mer(); };
}

async function boot() {
  try {
    const me = await api('/api/auth/me', { headers: H() });
    $('#login').hidden = true; $('#main').hidden = false; $('#me').textContent = `${me.name} (${me.role})`; window.__role = me.role;
    const tabs = [...document.querySelectorAll('.tabs button')];
    tabs.forEach((b) => { b.hidden = !TABS[b.dataset.t].includes(me.role); });
    const first = tabs.find((b) => !b.hidden); first.click();
  } catch (e) { sessionStorage.removeItem('ra_token'); $('#m').textContent = sessionStorage.ra_token ? e.message : ''; $('#login').hidden = false; $('#main').hidden = true; }
}
if (sessionStorage.ra_token) boot();
