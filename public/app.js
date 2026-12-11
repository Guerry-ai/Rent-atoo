const $ = (id) => document.getElementById(id);
const fmt = (n) => new Intl.NumberFormat('es', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let vehicles = [], last = null;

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
    <div class="price">${fmt(v.price)}</div><small>${v.stock > 0 ? v.stock + ' disponibles' : 'Agotado'}</small><br><br>
    <button onclick="pick('${esc(v.slug)}')">Simular</button></div>`).join('');
  $('veh').innerHTML = vehicles.map((v) => `<option value="${esc(v.slug)}">${esc(v.brand)} ${esc(v.model)}</option>`).join('');
  $('veh').onchange = setupDown; $('down').oninput = $('weeks').oninput = calc;
  setupDown();
}
window.pick = (slug) => { $('veh').value = slug; setupDown(); location.hash = 'simular'; };

function setupDown() {
  const v = vehicles.find((x) => x.slug === $('veh').value), d = $('down');
  d.min = Math.ceil(v.price * v.min_down_pct); d.max = Math.floor(v.price * 0.6);
  d.step = 100; d.value = d.min; calc();
}

async function calc() {
  $('downL').textContent = fmt($('down').value); $('weeksL').textContent = $('weeks').value;
  try {
    last = await api(`/api/quote?vehicle=${$('veh').value}&down=${$('down').value}&weeks=${$('weeks').value}`);
    $('qerr').textContent = '';
    $('wk').textContent = fmt(last.weeklyPayment); $('pr').textContent = fmt(last.principal);
    $('in').textContent = fmt(last.totalInterest); $('tot').textContent = fmt(last.totalPaid);
    $('own').textContent = last.ownershipAtStart + '%';
    $('sch').innerHTML = last.schedule.map((r) => `<div style="font-size:.8rem;color:var(--mut)">Sem ${r.week} · ${r.ownership}%</div><div class="bar"><i style="width:${r.ownership}%"></i></div>`).join('');
  } catch (e) { last = null; $('qerr').textContent = e.message; }
}

$('form').onsubmit = async (e) => {
  e.preventDefault(); const m = $('fmsg'); m.className = 'msg';
  if (!last) { m.className = 'msg err'; m.textContent = 'Corrige el simulador primero'; return; }
  const body = Object.fromEntries(new FormData(e.target));
  Object.assign(body, { vehicle: $('veh').value, down: Number($('down').value), weeks: Number($('weeks').value) });
  try {
    const r = await api('/api/applications', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    m.className = 'msg ok'; m.textContent = `Solicitud #${r.id} recibida. Te contactaremos pronto.`; e.target.reset();
  } catch (err) { m.className = 'msg err'; m.textContent = err.message; }
};
init();
