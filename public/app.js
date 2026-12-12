const $ = (id) => document.getElementById(id);
const fmt = (n) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(n);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let vehicles = [];

async function api(p, o) {
  const r = await fetch(p, o); const b = await r.json();
  if (!r.ok) throw new Error(b.error || 'Error'); return b;
}

async function init() {
  vehicles = await api('/api/vehicles');
  $('catalogo').innerHTML = vehicles.map((v) => `<div class="card">
    <div class="car" style="background:linear-gradient(135deg,${esc(v.color)},#0b1220)">${esc(v.model)}</div>
    <h3>${esc(v.brand)} ${esc(v.model)}</h3><div>${esc(v.body)} · ${v.seats} plazas${v.range_km ? ` · ${v.range_km} km` : ''}</div>
    <p>${esc(v.description)}</p><ul>${v.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
    <div class="price">${fmt(v.weekly_rent)} <small>/ semana · ${v.rent_weeks} sem</small></div><small>Valor comercial ${fmt(v.price)}</small><br><small>${v.stock > 0 ? v.stock + ' disponibles' : 'Agotado'}</small><br><br>
    <button onclick="pick('${esc(v.slug)}')">Simular</button></div>`).join('');
  $('veh').innerHTML = vehicles.map((v) => `<option value="${esc(v.slug)}">${esc(v.brand)} ${esc(v.model)}</option>`).join('');
  $('veh').onchange = calc; calc();
}
window.pick = (slug) => { $('veh').value = slug; calc(); location.hash = 'simular'; };

async function calc() {
  const q = await api(`/api/quote?vehicle=${$('veh').value}`), p = q.purchase;
  $('wk').textContent = fmt(q.rent.weeklyRent); $('wks').textContent = q.rent.weeks + ' semanas'; $('tr').textContent = fmt(q.rent.totalRent);
  $('cv').textContent = fmt(p.commercialValue); $('dp').textContent = (p.discountPct * 100) + '%'; $('ds').textContent = '− ' + fmt(p.discount); $('pp').textContent = fmt(p.price);
  $('ea').textContent = (p.ea * 100).toFixed(0) + '% E.A.'; $('mr').textContent = (p.monthlyRate * 100).toFixed(3) + '%';
  $('opts').innerHTML = p.options.map((o) => `<div class="row"><span>${o.months} meses</span><b>${fmt(o.monthlyPayment)} / mes</b></div>`).join('');
  $('apply').href = `aplicar.html?vehicle=${$('veh').value}`; $('model').href = `/api/contract-model/${$('veh').value}`; $('model').target = '_blank';
}

init();
