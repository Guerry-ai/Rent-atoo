import { $, esc, money, api } from './common.js';
const q = new URLSearchParams(location.search);
if (q.get('t')) { localStorage.setItem('ra_portal', q.get('t')); history.replaceState(null, '', location.pathname + (q.get('paid') ? `?paid=${q.get('paid')}` : '')); }
let code = localStorage.getItem('ra_portal');
const H = () => ({ 'x-portal': code });
const P = (p, o = {}) => api('/api/portal' + p, { ...o, headers: H() });

$('#go').onclick = () => { code = $('#code').value.trim(); localStorage.setItem('ra_portal', code); start(); };
document.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('#app > section').forEach((s) => s.hidden = s.id !== 't-' + b.dataset.t);
  if (b.dataset.t === 'pagos') pagos();
  if (b.dataset.t === 'cond') cond();
  if (b.dataset.t === 'plan') plan();
});

async function cuenta() {
  const s = await P('/statement'); $('#who').textContent = `${s.holder.full_name} · ${s.holder.plate}`;
  const t = s.totals;
  $('#t-cuenta').innerHTML = `<div class="two"><div class="card"><div class="small">Saldo vencido</div><div class="big ${t.overdue ? 'neg' : ''}">${money(t.overdue)}</div>
    ${s.next ? `<div class="small">Próximo cobro: ${s.next.date} · ${money(s.next.amount)}</div>` : '<div class="small">Sin cobros pendientes</div>'}
    <div class="row"><span>Pagado</span><b>${money(t.paid)}</b></div><div class="row"><span>Pendiente del contrato</span><b>${money(s.remainingToPay)}</b></div>
    <div class="row"><span>Canon pendiente</span><b>${money(s.rentRemaining)}</b></div><div class="row"><span>Semanas cubiertas</span><b>${s.weeksCovered} / ${s.contract.weeks}</b></div><div class="bar"><i style="width:${(s.weeksCovered / s.contract.weeks) * 100}%"></i></div>
    <h4>Opción de compra</h4><div class="small">Valor comercial ${money(s.purchase.commercialValue)} − ${s.purchase.discountPct * 100}% = <b>${money(s.purchase.price)}</b> · ${(s.purchase.ea * 100).toFixed(0)}% E.A.</div>
    ${s.purchase.options.map((x) => `<div class="row"><span>${x.months} meses</span><b>${money(x.monthlyPayment)} / mes</b></div>`).join('')}
    <div class="small">${s.purchase.exercisedMonths ? `Opción ejercida a ${s.purchase.exercisedMonths} meses.` : s.purchase.eligible ? 'Ya puedes ejercerla: solicítala a tu asesor.' : 'Disponible al terminar de pagar el canon y sin mora.'}</div>
    <h4>Pagar con Wompi (PSE, tarjeta, Nequi)</h4><label>Monto</label><input id="amt" type="number" value="${t.overdue || s.next?.amount || ''}" min="5000">
    <br><br><button id="pay" ${s.paymentsEnabled ? '' : 'disabled'}>Pagar</button><div class="msg" id="pm">${s.paymentsEnabled ? '' : 'Pagos en línea no disponibles'}</div></div>
    <div class="card"><h4>Movimientos</h4><div style="max-height:420px;overflow:auto"><table><thead><tr><th>Fecha</th><th>Concepto</th><th>Cargo</th><th>Abono</th><th>Saldo</th></tr></thead><tbody>
    ${s.entries.filter((e) => e.type !== 'cargo' || e.date <= new Date().toISOString().slice(0, 10) || true).map((e) => `<tr><td>${e.date}</td><td>${esc(e.concept)}</td><td>${e.debit ? money(e.debit) : ''}</td><td>${e.credit ? money(e.credit) : ''}</td><td>${money(e.balance)}</td></tr>`).join('')}</tbody></table></div></div></div>`;
  $('#pay').onclick = async () => {
    const m = $('#pm'); m.className = 'msg';
    try {
      const r = await P('/pay', { method: 'POST', body: { amount: Number($('#amt').value) } });
      if (r.checkoutUrl) location.href = r.checkoutUrl;
      else { await P('/pay/simulate', { method: 'POST', body: { reference: r.reference } }); m.className = 'msg ok'; m.textContent = 'Pago simulado aplicado'; cuenta(); }
    } catch (e) { m.className = 'msg err'; m.textContent = e.message; }
  };
}

async function pdfOpen(path, name) {
  const r = await fetch('/api/portal' + path, { headers: H() }); if (!r.ok) throw new Error('No se pudo descargar el documento');
  const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = name; a.click();
}

async function contrato(msg) {
  const c = await P('/contract'), sig = c.signature;
  $('#t-contrato').innerHTML = `<div class="card" style="max-width:640px"><h3>Contrato de arrendamiento con opción de compra</h3>
    ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
    ${c.signedAt ? `<p class="ok">✅ Contrato firmado electrónicamente (${esc(c.signedAt)}).</p>` : `<p>Revisa el contrato y fírmalo con DocuSign. ${sig?.status === 'enviado' ? 'Tienes una firma en curso.' : ''}</p>`}
    <button class="ghost" id="cpdf">📄 ${c.signedAt ? 'Descargar contrato (vista previa)' : 'Descargar contrato para revisión'}</button>
    ${c.canSign ? ' <button id="csign">Firmar con DocuSign</button>' : ''}
    ${c.files.map((f) => `<p><a href="${f.url}" target="_blank">${f.kind === 'contrato_firmado' ? 'Contrato firmado (PDF)' : 'Certificado de finalización DocuSign'}</a></p>`).join('')}
    <div class="msg err" id="cm"></div></div>`;
  $('#cpdf').onclick = () => pdfOpen('/contract/pdf', 'contrato.pdf').catch((e) => { $('#cm').textContent = e.message; });
  if ($('#csign')) $('#csign').onclick = async () => { try { location.href = (await P('/contract/signature', { method: 'POST' })).signingUrl; } catch (e) { $('#cm').textContent = e.message; } };
  return c;
}

async function mant() {
  const m = await P('/maintenance'), pill = { realizado: 'ok', vencido: 'bad', pendiente: 'warn' };
  $('#t-mant').innerHTML = `<div class="two"><div><h3>Programación anual</h3>${m.schedule.map((y) => `<div class="card" style="margin-bottom:12px"><h4>Año ${y.year}</h4>${y.items.map((i) =>
    `<div class="row"><span>${esc(i.name)}<br><span class="small">${i.dueDate}${i.intervalKm ? ` · o cada ${i.intervalKm.toLocaleString('es-CO')} km` : ''}</span></span><span class="pill ${pill[i.status]}">${i.status}</span></div>`).join('')}</div>`).join('')}</div>
    <div><div class="card"><h3>Agendar cita</h3><label>Centro de servicio</label><select id="ctr">${m.centers.map((c) => `<option value="${c.id}">${esc(c.name)} — ${esc(c.city)}</option>`).join('')}</select>
    <label>Tipo</label><select id="typ"><option value="mantenimiento_programado">Mantenimiento programado</option><option value="revision">Revisión</option><option value="reparacion">Reparación</option></select>
    <label>Fecha y hora (lun–sáb, 7:00–16:30)</label><input id="when" type="datetime-local" step="1800"><br><br><button id="book">Agendar</button><div class="msg" id="bm"></div></div>
    <div class="card" style="margin-top:12px"><h4>Mis citas</h4>${m.appointments.map((a) => `<div class="row"><span>${esc(a.scheduled_at.replace('T', ' '))} · ${esc(a.center)}<br><span class="small">${esc(a.type)}</span></span><span>${a.status === 'programada' ? `<button class="ghost" data-c="${a.id}">Cancelar</button>` : `<span class="pill">${a.status}</span>`}</span></div>`).join('') || '<p class="small">Sin citas</p>'}</div></div></div>`;
  $('#book').onclick = async () => { const b = $('#bm'); b.className = 'msg';
    try { await P('/appointments', { method: 'POST', body: { centerId: Number($('#ctr').value), type: $('#typ').value, scheduledAt: $('#when').value } }); mant(); }
    catch (e) { b.className = 'msg err'; b.textContent = e.message; } };
  document.querySelectorAll('[data-c]').forEach((b) => b.onclick = async () => { await P(`/appointments/${b.dataset.c}/cancel`, { method: 'POST' }); mant(); });
}

const AV = { disponible: ['ok', 'Disponible'], bajo: ['warn', 'Pocas unidades'], agotado: ['bad', 'Agotado'], sin_registro: ['warn', 'Sin registro'] };
async function rep() {
  const d = await P('/parts'), cats = { garantia: 'Garantía', mantenimiento: 'Mantenimiento' };
  const draw = () => {
    const f = $('#rq')?.value.toLowerCase() || '', c = $('#rc')?.value || '';
    $('#rl').innerHTML = d.parts.filter((x) => (!c || x.category === c) && (!f || `${x.name} ${x.sku} ${x.system}`.toLowerCase().includes(f))).map((x) => `<tr><td>${esc(x.name)}<br><span class="small">${esc(x.sku)} · ${esc(x.system)}</span>${x.description ? `<br><span class="small">${esc(x.description)}</span>` : ''}</td>
      <td>${cats[x.category]}</td><td>${x.warranty ? `${x.warranty.inWarranty ? '<span class="pill ok">Vigente</span>' : '<span class="pill bad">Vencida</span>'}<br><span class="small">hasta ${x.warranty.until}${x.warranty.km ? ` o ${x.warranty.km.toLocaleString('es-CO')} km` : ''}</span>` : '<span class="small">—</span>'}</td>
      <td class="small">${esc(x.planServices.join(', ')) || '—'}</td>
      <td>${x.availability.map((a) => `<div class="small">${esc(a.center)} (${esc(a.city)}): <span class="pill ${AV[a.status][0]}">${AV[a.status][1]}</span></div>`).join('') || '<span class="small">Sin centros</span>'}</td></tr>`).join('') || '<tr><td colspan="5" class="small">Sin resultados.</td></tr>';
  };
  $('#t-rep').innerHTML = `<div style="padding:0 5vw"><h3>Inventario de repuestos de tu vehículo</h3><p class="small">Repuestos de garantía y mantenimiento compatibles con tu vehículo y su disponibilidad en cada centro de servicio. Odómetro registrado: ${d.odometer.toLocaleString('es-CO')} km. Referencia según listado vigente del fabricante/operador; confirma con el centro antes de tu cita.</p>
    <input id="rq" placeholder="Buscar repuesto, SKU o sistema"> <select id="rc"><option value="">Todas las categorías</option><option value="garantia">Garantía</option><option value="mantenimiento">Mantenimiento</option></select>
    <table><thead><tr><th>Repuesto</th><th>Categoría</th><th>Garantía</th><th>Usado en</th><th>Disponibilidad por centro</th></tr></thead><tbody id="rl"></tbody></table></div>`;
  $('#rq').oninput = draw; $('#rc').onchange = draw; draw();
}

async function ia() {
  const docs = await P('/assistant/docs');
  $('#t-ia').innerHTML = `<div style="padding:0 5vw;max-width:760px"><h3>Asistente</h3><p class="small">Responde con base en tu contrato, pólizas, manuales y actas de tu vehículo. Si no encuentra la respuesta te lo dice; para casos contractuales o de garantía confirma con un asesor.</p>
    <div id="ihist"></div><input id="iq" placeholder="Escribe tu pregunta (ej. ¿cuánto tarda la carga rápida?)" maxlength="500"><button id="ig">Preguntar</button>
    <details style="margin-top:14px"><summary class="small">Documentos consultados (${docs.length})</summary>${docs.map((d) => `<div class="row"><span>${esc(d.title)}<br><span class="small">${esc(d.typeLabel)}</span></span><b class="small">v${esc(d.version)}</b></div>`).join('') || '<p class="small">Aún no hay documentos cargados.</p>'}</details></div>`;
  const go = async () => { const q = $('#iq').value.trim(); if (q.length < 3) return; $('#iq').value = '';
    const box = document.createElement('div'); box.className = 'card'; box.style.marginBottom = '12px'; box.innerHTML = `<b>${esc(q)}</b><div class="small">Buscando…</div>`; $('#ihist').prepend(box);
    try { const r = await P('/assistant/ask', { method: 'POST', body: { question: q } });
      box.innerHTML = `<b>${esc(q)}</b>${r.answer ? `<p>${esc(r.answer)}</p>` : ''}${r.message ? `<p class="small">${esc(r.message)}</p>` : ''}${r.sources.length ? `<div class="small">${r.mode === 'ia' ? 'Fuentes' : 'Fragmentos relevantes'}:</div>` : ''}${r.sources.map((x) => `<div class="row"><span><b>[${x.n}] ${esc(x.title)}</b> <span class="small">v${esc(x.version)}${x.page ? ' · pág. ' + x.page : ''}</span><br><span class="small">${esc(x.snippet)}</span></span></div>`).join('')}`;
    } catch (e) { box.innerHTML = `<b>${esc(q)}</b><p class="err">${esc(e.message)}</p>`; } };
  $('#ig').onclick = go; $('#iq').onkeydown = (e) => e.key === 'Enter' && go();
}

async function actas() {
  const a = await P('/acts');
  $('#t-actas').innerHTML = a.map((x) => `<div class="card" style="margin-bottom:12px"><b>${x.number}</b> · ${esc(x.scheduled_at.replace('T', ' '))} · ${esc(x.center)}
    <div class="small">${x.services.map((s) => esc(s.name)).join(', ')}</div><br>
    <a class="btn" href="acta.html?id=${x.id}" target="_blank">Ver / imprimir</a> ${x.customer_signed_at ? `<span class="pill ok">Firmada ${esc(x.customer_signed_at)}</span>` : ''}</div>`).join('') || '<p class="small">Aún no hay actas.</p>';
}

async function insp() {
  const list = await P('/inspections');
  $('#t-insp').innerHTML = list.map((i) => `<div class="card" style="margin-bottom:12px"><h4>Inspección de ${i.kind} · ${esc(i.created_at)}</h4><div class="small">Odómetro: ${i.odometer ?? '—'} km</div><div class="thumbs">
    ${i.slots.map((s) => s.media ? `<figure>${s.type === 'video' ? `<video src="${s.media.url}" controls preload="none"></video>` : `<img loading="lazy" src="${s.media.url}">`}<figcaption>${esc(s.label)}</figcaption></figure>` : '').join('')}</div></div>`).join('') || '<p class="small">Sin inspecciones registradas.</p>';
}

async function start() {
  try { await cuenta(); $('#gate').style.display = 'none'; $('#app').hidden = false; mant(); rep(); ia(); actas(); insp();
    let cmsg = '';
    if (q.get('contract')) {
      history.replaceState(null, '', location.pathname);
      try { await P('/contract/finalize', { method: 'POST' }); } catch (e) { cmsg = e.message; }
      document.querySelector('[data-t=contrato]').click();
    }
    const c = await contrato(cmsg);
    if (!c.signedAt && c.canSign) document.querySelector('[data-t=contrato]').textContent = 'Contrato ⚠ por firmar';
    if (q.get('paid')) $('#t-cuenta').insertAdjacentHTML('afterbegin', '<p class="ok" style="padding:0 5vw">Procesando tu pago… se reflejará en tu estado de cuenta al confirmarse.</p>'); }
  catch (e) { $('#gate').style.display = 'block'; $('#app').hidden = true; if (code) $('#gerr').textContent = e.message; }
}
code ? start() : ($('#gate').style.display = 'block');

async function pagos() {
  const h = await P('/payments');
  $('#t-pagos').innerHTML = `<div class="card"><h3>Historial de pagos (pasarela Wompi)</h3><div class="row"><span>Total aprobado</span><b>${money(h.totals.approved)}</b></div><div class="row"><span>Pendientes</span><b>${h.totals.pending}</b></div>
  <table><thead><tr><th>Fecha</th><th>Referencia</th><th>Valor</th><th>Medio</th><th>Estado</th><th></th></tr></thead><tbody>${h.payments.map((p) => `<tr><td>${esc((p.updatedAt || p.createdAt || '').slice(0, 16))}</td><td class="small">${esc(p.reference)}</td><td>${money(p.amount)}</td><td>${esc(p.method || '—')}</td><td><span class="pill ${p.status === 'aprobado' ? 'ok' : p.status === 'pendiente' ? 'warn' : 'bad'}">${esc(p.status)}</span></td>
  <td>${p.status === 'pendiente' ? `<button class="ghost" data-rf="${esc(p.reference)}">Verificar</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6">Sin pagos registrados</td></tr>'}</tbody></table><div class="msg" id="pgm"></div></div>`;
  $('#t-pagos').querySelectorAll('[data-rf]').forEach((b) => b.onclick = async () => { try { const r = await P(`/payments/${b.dataset.rf}/refresh`, { method: 'POST' }); $('#pgm').textContent = `Estado: ${r.status}`; pagos(); } catch (e) { $('#pgm').textContent = e.message; } });
}

async function cond() {
  const d = await P('/driving'), T = $('#t-cond');
  if (!d.authorized) { T.innerHTML = '<div class="card"><h3>Mi conducción</h3><p class="small">Disponible cuando firmes la autorización de analítica de conducción y mantenimiento predictivo.</p></div>'; return; }
  const g = d.driving;
  T.innerHTML = `<div class="card"><h3>Mi conducción (últimos ${g.days || 30} días)</h3>${g.score == null ? `<p class="small">${esc(g.reason)}</p>` : `<div class="row"><span>Indicador</span><b>${g.score}/100 · ${esc(g.level)}</b></div><div class="row"><span>Km recorridos</span><b>${g.km}</b></div>
  ${g.tips.map((t) => `<p><b>${esc(t.event.replace('_', ' '))}</b> (${t.per100km} por 100 km)<br><span class="small">${esc(t.tip)}</span></p>`).join('') || '<p class="small">¡Buen manejo! Sin hábitos para corregir.</p>'}`}
  <p class="small">Indicador de acompañamiento: no usa tu ubicación ni se usa para sancionarte.</p>
  <h4>Próximos servicios previstos</h4>${d.nextServices.slice(0, 4).map((s) => `<div class="row"><span>${esc(s.name)}</span><b>${s.dueDate} · por ${esc(s.dueBy)}</b></div>`).join('')}
  <h4>Repuestos en camino</h4>${d.partsOnTheWay.map((o) => `<div class="row"><span>${esc(o.part)} ×${o.qty} · ${esc(o.status)}${o.eta ? ' · llega ' + esc(o.eta) : ''}<br><span class="small">${o.deliveryMode === 'domicilio' ? 'A tu domicilio: ' + esc(o.address) : 'Taller aliado: ' + esc(o.address)}</span></span>${o.deliveryMode === 'domicilio' ? `<button class="ghost" data-rcv="${o.id}">Ya lo recibí</button>` : ''}</div>`).join('') || '<p class="small">Ninguno.</p>'}</div>`;
  T.querySelectorAll('[data-rcv]').forEach((b) => b.onclick = async () => { await P(`/parts-orders/${b.dataset.rcv}/received`, { method: 'POST' }); cond(); });
}

async function plan() {
  const T = $('#t-plan'), [ap, pf, inc, sv, pt] = await Promise.all([P('/autopay'), P('/notifications/prefs'), P('/income'), P('/services'), P('/points')]), e = ap.enrollment, KIND = { soat: 'SOAT', seguro: 'Seguro todo riesgo', microcredito: 'Microcrédito' };
  T.innerHTML = `<div class="card"><h3>Pago automático</h3>${e && e.status === 'activo' ? `<p>Activo con tarjeta <b>${esc(e.card || '')}</b>. Cobramos solo lo vencido, hasta ${money(e.maxAmount)} por cobro.</p><button class="ghost" id="apc">Cancelar pago automático</button>`
    : e && e.status === 'suspendido' ? `<p class="small">Suspendido por cobros fallidos (${esc(e.lastError || '')}). Vuelve a inscribirte con otro medio de pago.</p>` : ''}
  ${!e || e.status !== 'activo' ? (ap.available ? `<p class="small">${esc(ap.terms.text.replace('{tope}', '…'))}</p><label>Tope por cobro (COP)<input id="apmax" type="number" min="${ap.terms.minMax}" value="${Math.max(ap.terms.minMax, 1500000)}"></label>
    ${ap.wompi ? `<label>Número de tarjeta<input id="apn" inputmode="numeric" autocomplete="cc-number"></label><label>Titular<input id="aph" autocomplete="cc-name"></label>
    <label>Vence (MM / AA)<input id="ape" placeholder="MM/AA" autocomplete="cc-exp"></label><label>CVC<input id="apc2" inputmode="numeric" autocomplete="cc-csc"></label>
    <p class="small">Los datos de la tarjeta se envían directamente a Wompi; Rent-atoo solo guarda el medio de pago tokenizado. ${ap.wompi.acceptance ? `<a href="${esc(ap.wompi.acceptance.permalink || '#')}" target="_blank" rel="noopener">Términos de Wompi</a>` : ''}</p>`
      : `<label>Token de tarjeta<input id="aptok" placeholder="tok_…"></label><label>Token de aceptación<input id="apacc" placeholder="acceptance_token"></label>`}
    <label><input type="checkbox" id="apok"> Acepto la autorización de débito automático</label><button id="apgo">Activar pago automático</button>` : '<p class="small">Aún no disponible: la pasarela de pagos no está configurada.</p>') : ''}<p class="small" id="apm"></p></div>
  <div class="card"><h3>Avisos</h3><label><input type="checkbox" id="pw" ${pf.whatsapp ? 'checked' : ''} ${pf.whatsappAvailable ? '' : 'disabled'}> Recibir avisos por WhatsApp (cuotas, citas, repuestos, pagos)</label>
    <label><input type="checkbox" id="pp" ${pf.push ? 'checked' : ''}> Notificaciones en la app</label><p class="small">${pf.whatsappAvailable ? 'Puedes retirar tu autorización en cualquier momento.' : 'WhatsApp aún no está habilitado por la empresa.'}</p></div>
  <div class="card"><h3>Mis ingresos</h3><p class="small">Declara tus ingresos semanales para ayudarnos a ajustar tu plan si baja tu actividad. ${inc.dropDetected ? `<b>Detectamos una caída del ${(inc.dropPct * 100).toFixed(0)} %: escríbenos y buscamos una alternativa.</b>` : ''}</p>
    <div class="row"><span>Promedio últimas 4 semanas</span><b>${inc.avgLast4 ? money(inc.avgLast4) : '—'}</b></div><div class="row"><span>Canon / ingresos</span><b>${inc.affordability ?? '—'}</b></div>
    <label>Semana (cualquier día)<input id="iw" type="date"></label><label>Ingreso de esa semana (COP)<input id="ia" type="number" min="0"></label><button id="ig">Guardar</button>
    <label><input type="checkbox" id="ic" ${inc.platformFeedAuthorized ? 'checked disabled' : ''}> Autorizo que las plataformas aliadas reporten mis ingresos semanales a Rent-atoo</label><p class="small" id="im"></p></div>
  <div class="card"><h3>Servicios</h3>${sv.leads.map((l) => `<div class="row"><span>${esc(KIND[l.kind] || l.kind)}</span><b>${esc(l.status)}</b></div>`).join('')}
    <select id="sk"><option value="soat">SOAT</option><option value="seguro">Seguro todo riesgo</option><option value="microcredito">Microcrédito (solicitud de contacto)</option></select><input id="sa" type="number" placeholder="Monto (solo microcrédito)">
    <label><input type="checkbox" id="ss"> Autorizo compartir mis datos de contacto con la entidad aliada</label><button id="sg">Solicitar contacto</button><p class="small" id="sm">Rent-atoo no otorga créditos: la entidad aliada evalúa y decide.</p></div>
  <div class="card"><h3>Club ATOO · ${pt.balance} puntos</h3><p class="small">Ganas puntos por pagos al día y mantenimientos realizados. (No dependen de tu forma de conducir.)</p>
    ${pt.rewards.map((r) => `<div class="row"><span>${esc(r.name)} · ${r.points} pts</span>${pt.balance >= r.points ? `<button class="ghost" data-rw="${r.id}">Canjear</button>` : ''}</div>`).join('')}
    ${pt.history.slice(0, 8).map((h) => `<div class="row small"><span>${esc(h.reason)}</span><b>${h.points > 0 ? '+' : ''}${h.points}</b></div>`).join('')}</div>`;
  const msg = (id, t) => { $(id).textContent = t; };
  if ($('#apgo')) $('#apgo').onclick = async () => {
    try {
      let cardToken, acceptanceToken;
      if (ap.wompi) {
        if (!ap.wompi.acceptance) throw new Error('No se pudo obtener los términos de Wompi; intenta más tarde');
        const [mm, yy] = $('#ape').value.split('/').map((x) => x.trim()), r = await fetch(`${ap.wompi.apiUrl}/tokens/cards`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ap.wompi.publicKey}` },
          body: JSON.stringify({ number: $('#apn').value.replace(/\s/g, ''), cvc: $('#apc2').value, exp_month: mm, exp_year: yy?.slice(-2), card_holder: $('#aph').value }) });
        const j = await r.json().catch(() => ({})); if (!r.ok || !j.data?.id) throw new Error('Wompi no aceptó la tarjeta: revisa los datos');
        cardToken = j.data.id; acceptanceToken = ap.wompi.acceptance.token;
      } else { cardToken = $('#aptok').value.trim(); acceptanceToken = $('#apacc').value.trim(); }
      await P('/autopay', { method: 'POST', body: { cardToken, acceptanceToken, maxAmount: Number($('#apmax').value), accept: $('#apok').checked } }); plan();
    } catch (x) { msg('#apm', x.message); }
  };
  if ($('#apc')) $('#apc').onclick = async () => { await P('/autopay', { method: 'DELETE' }); plan(); };
  $('#pw').onchange = async () => { await P('/notifications/prefs', { method: 'PUT', body: { whatsapp: $('#pw').checked } }); };
  $('#pp').onchange = async () => { await P('/notifications/prefs', { method: 'PUT', body: { push: $('#pp').checked } }); };
  $('#ig').onclick = async () => { try { await P('/income', { method: 'POST', body: { entries: [{ weekStart: $('#iw').value, amount: Number($('#ia').value) }] } }); plan(); } catch (x) { msg('#im', x.message); } };
  $('#ic').onchange = async () => { if ($('#ic').checked) { await P('/income/consent', { method: 'POST', body: { accept: true } }); plan(); } };
  $('#sg').onclick = async () => { try { const b = { kind: $('#sk').value, shareData: $('#ss').checked }; if (b.kind === 'microcredito') b.amount = Number($('#sa').value); const r = await P('/services/leads', { method: 'POST', body: b }); msg('#sm', r.disclaimer || 'Solicitud enviada: te contactaremos.'); plan(); } catch (x) { msg('#sm', x.message); } };
  T.querySelectorAll('[data-rw]').forEach((b) => b.onclick = async () => { try { await P('/points/redeem', { method: 'POST', body: { rewardId: b.dataset.rw } }); plan(); } catch (x) { alert(x.message); } });
}
