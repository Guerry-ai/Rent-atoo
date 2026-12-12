// Riesgo de mora (scorecard logístico explicable), salud de batería (SoH), valor residual y economía por contrato (TCO, margen, TIR).
// Los coeficientes iniciales son un PRIOR experto referencial; se reemplazan por los entrenados (regresión logística) cuando hay datos suficientes.
// El indicador de conducción NO es una variable del modelo: la autorización firmada indica que no se usa para sancionar ni decidir.
import { purchaseOffer } from './calc.js';

const MS = 864e5, D = (s) => Date.parse(s + 'T00:00:00Z'), dstr = (ms) => new Date(ms).toISOString().slice(0, 10), days = (a, b) => Math.round((D(b) - D(a)) / MS);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const FEATURES = [
  ['dias_mora', 'Días de mora actuales'], ['pagos_tardios', 'Proporción de cuotas pagadas tarde (últimas 12 semanas)'], ['max_atraso', 'Mayor atraso reciente en días'],
  ['saldo_vencido', 'Saldo vencido frente al canon'], ['pagos_fallidos', 'Pagos rechazados o con error (30 días)'], ['caida_uso', 'Caída en el uso del vehículo (km/día)'],
  ['carga_canon', 'Canon frente a ingresos declarados'], ['caida_ingresos', 'Caída de ingresos declarados'],
];
export const PRIOR = { intercept: -3.2, weights: [2.2, 2.0, 1.2, 1.5, 0.8, 0.6, 0.9, 0.7] };
const ACTIONS = {
  dias_mora: 'Contacto inmediato y oferta de acuerdo de pago', pagos_tardios: 'Activar recaudo automático o ajustar la fecha de pago a su flujo de ingresos',
  max_atraso: 'Recordatorio previo al vencimiento y seguimiento de compromiso', saldo_vencido: 'Proponer plan de pagos para el saldo acumulado',
  pagos_fallidos: 'Verificar el medio de pago y ofrecer alternativas (PSE, Nequi, efectivo)', caida_uso: 'Contactar para entender la causa (¿vehículo parado, falla, cambio de actividad?)',
  carga_canon: 'Revisar la capacidad de pago con el conductor y explorar alternativas', caida_ingresos: 'Contacto de acompañamiento y revisión temprana del plan de pagos',
};

// ---- Carga de datos de un contrato (una sola lectura para calcular muchas fechas) ----
export function loadContract(db, id) {
  const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(id); if (!c) return null;
  const ledger = db.prepare('SELECT type, entry_date d, amount FROM ledger WHERE contract_id=? ORDER BY entry_date, id').all(id);
  const pays = db.prepare("SELECT status, substr(created_at,1,10) d FROM payments WHERE contract_id=?").all(id);
  const tele = db.prepare('SELECT substr(ts,1,10) d, odometer FROM telemetry WHERE unit_id=? AND odometer IS NOT NULL ORDER BY ts').all(c.unit_id);
  const income = db.prepare('SELECT week_start d, amount FROM driver_income WHERE contract_id=? ORDER BY week_start').all(id);
  return { c, ledger, pays, tele, income };
}
const cumAt = (ledger, d) => {
  let ch = 0, cr = 0; for (const e of ledger) { if (e.d > d) break; if (e.type === 'pago') cr += e.amount; else if (e.amount >= 0) ch += e.amount; else cr -= e.amount; } return { ch, cr };
};
export function overdueAge(ledger, d) { // antigüedad (días) del cargo vencido más antiguo con saldo — FIFO
  let credit = 0; for (const e of ledger) if (e.d <= d && (e.type === 'pago' || e.amount < 0)) credit += Math.abs(e.amount);
  for (const e of ledger) { if (e.d > d || e.type === 'pago' || e.amount < 0) continue; if (e.amount > credit) return days(e.d, d); credit -= e.amount; }
  return 0;
}
export function featuresAt(data, asOf) {
  const { c, ledger, pays, tele, income } = data, lim = dstr(D(asOf) - 84 * MS), weekly = c.weekly_payment || 1;
  const { ch, cr } = cumAt(ledger, asOf), overdue = Math.max(0, ch - cr);
  const charges = ledger.filter((e) => e.type === 'cargo' && e.d <= asOf && e.d >= lim);
  let late = 0, maxLag = 0;
  for (const e of charges) {
    const need = cumAt(ledger, e.d).ch; let when = null;
    const dates = [...new Set(ledger.filter((x) => x.type === 'pago' && x.d >= e.d && x.d <= asOf).map((x) => x.d))];
    for (const d of [e.d, ...dates]) if (cumAt(ledger, d).cr >= need) { when = d; break; }
    const lag = when ? days(e.d, when) : days(e.d, asOf); if (lag > 3) late++; maxLag = Math.max(maxLag, lag);
  }
  const failed = pays.filter((p) => ['rechazado', 'error', 'anulado'].includes(p.status) && p.d <= asOf && p.d >= dstr(D(asOf) - 30 * MS)).length;
  const kmBetween = (a, b) => { const r = tele.filter((t) => t.d > a && t.d <= b).map((t) => t.odometer); return r.length >= 2 ? (Math.max(...r) - Math.min(...r)) / Math.max(1, days(a, b)) : null; };
  const recent = kmBetween(dstr(D(asOf) - 14 * MS), asOf), prior = kmBetween(dstr(D(asOf) - 42 * MS), dstr(D(asOf) - 14 * MS));
  const usageDrop = recent != null && prior > 0 ? clamp((prior - recent) / prior, 0, 1) : 0;
  const inc = income.filter((i) => i.d <= asOf && i.d >= dstr(D(asOf) - 28 * MS)), inc4 = inc.length ? inc.reduce((s, i) => s + i.amount, 0) / inc.length : null;
  const prev = income.filter((i) => i.d < dstr(D(asOf) - 28 * MS) && i.d >= dstr(D(asOf) - 84 * MS)), prev8 = prev.length ? prev.reduce((s, i) => s + i.amount, 0) / prev.length : null;
  const x = [clamp(overdueAge(ledger, asOf), 0, 90) / 90, charges.length ? late / charges.length : 0, clamp(maxLag, 0, 60) / 60, clamp(overdue / weekly, 0, 8) / 8,
    clamp(failed, 0, 5) / 5, usageDrop, inc4 ? clamp(weekly / inc4, 0, 1.5) / 1.5 : 0, inc4 != null && prev8 ? (inc4 < prev8 * 0.7 ? 1 : 0) : 0];
  return x;
}

// ---- Modelo logístico ----
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
export const predict = (m, x) => sigmoid(m.intercept + m.weights.reduce((s, w, i) => s + w * x[i], 0));
export function auc(scores, labels) {
  const pos = [], neg = []; scores.forEach((s, i) => (labels[i] ? pos : neg).push(s)); if (!pos.length || !neg.length) return null;
  let w = 0; for (const p of pos) for (const n of neg) w += p > n ? 1 : p === n ? 0.5 : 0; return w / (pos.length * neg.length);
}
export function fit(X, y, { iters = 1500, lr = 0.8, l2 = 0.01 } = {}) {
  const k = X[0].length, w = Array(k).fill(0); let b = Math.log(Math.max(1e-3, y.reduce((a, v) => a + v, 0) / y.length) / Math.max(1e-3, 1 - y.reduce((a, v) => a + v, 0) / y.length));
  for (let it = 0; it < iters; it++) {
    const gw = Array(k).fill(0); let gb = 0;
    for (let i = 0; i < X.length; i++) { const e = sigmoid(b + X[i].reduce((s, v, j) => s + v * w[j], 0)) - y[i]; gb += e; for (let j = 0; j < k; j++) gw[j] += e * X[i][j]; }
    b -= lr * gb / X.length; for (let j = 0; j < k; j++) w[j] -= lr * (gw[j] / X.length + l2 * w[j]);
  }
  return { intercept: b, weights: w };
}

// Muestras históricas: instantáneas semanales de contratos que NO están en mora (≤7 días); etiqueta = mora >7 días 28 días después.
export function buildDataset(db, today, { horizon = 28, step = 7, mora = 7 } = {}) {
  const X = [], y = [], who = [];
  for (const { id } of db.prepare('SELECT id FROM contracts').all()) {
    const data = loadContract(db, id); if (!data.ledger.length) continue;
    for (let t = D(data.c.start_date) + 28 * MS; t + horizon * MS <= D(today); t += step * MS) {
      const d = dstr(t); if (overdueAge(data.ledger, d) > mora) continue;
      X.push(featuresAt(data, d)); y.push(overdueAge(data.ledger, dstr(t + horizon * MS)) > mora ? 1 : 0); who.push(id);
    }
  }
  return { X, y, who };
}
export function trainMoraModel(db, today, by = null, minimums = { n: 100, pos: 10, neg: 10, auc: 0.6 }) {
  const { X, y, who } = buildDataset(db, today), pos = y.filter(Boolean).length, neg = y.length - pos;
  const metrics = { samples: y.length, positives: pos, negatives: neg, horizonDays: 28, definition: 'mora > 7 días a 28 días, sobre contratos sin mora al momento de la predicción' };
  let model = PRIOR, calibrated = false;
  if (y.length >= minimums.n && pos >= minimums.pos && neg >= minimums.neg) {
    const tr = [], te = []; who.forEach((id, i) => (id % 5 === 0 ? te : tr).push(i));
    const cand = fit(tr.map((i) => X[i]), tr.map((i) => y[i]));
    const evalIdx = te.length >= 20 && te.some((i) => y[i]) && te.some((i) => !y[i]) ? te : tr;
    const a = auc(evalIdx.map((i) => predict(cand, X[i])), evalIdx.map((i) => y[i]));
    metrics.auc = a == null ? null : +a.toFixed(3); metrics.evaluatedOn = evalIdx === te ? 'prueba (contratos no vistos)' : 'entrenamiento (muestra de prueba insuficiente)';
    metrics.priorAuc = +(auc(evalIdx.map((i) => predict(PRIOR, X[i])), evalIdx.map((i) => y[i])) ?? 0).toFixed(3);
    if (a != null && a >= minimums.auc) { model = cand; calibrated = true; } else metrics.reason = `AUC ${a?.toFixed(3) ?? 'n/d'} bajo el mínimo ${minimums.auc}: se conserva el prior experto`;
  } else metrics.reason = 'Datos insuficientes para calibrar: se usa el prior experto referencial';
  db.prepare('UPDATE risk_models SET active=0').run();
  const id = Number(db.prepare('INSERT INTO risk_models (params,metrics,calibrated,active,trained_by) VALUES (?,?,?,1,?)').run(JSON.stringify(model), JSON.stringify(metrics), +calibrated, by).lastInsertRowid);
  return { id, calibrated, metrics, model };
}
export function activeModel(db) {
  const m = db.prepare('SELECT * FROM risk_models WHERE active=1 ORDER BY id DESC').get();
  return m ? { id: m.id, model: JSON.parse(m.params), calibrated: !!m.calibrated, metrics: JSON.parse(m.metrics), trainedAt: m.trained_at } : { id: null, model: PRIOR, calibrated: false, metrics: { reason: 'Sin entrenamiento: prior experto referencial' }, trainedAt: null };
}
export const band = (p) => (p >= 0.45 ? 'alto' : p >= 0.2 ? 'medio' : 'bajo');
export function scoreContract(db, contractId, today, am = activeModel(db)) {
  const data = loadContract(db, contractId), x = featuresAt(data, today), inMora = overdueAge(data.ledger, today) > 7;
  // El modelo estima la probabilidad de ENTRAR en mora (se entrena con contratos al día): quien ya está en mora tiene riesgo alto por definición.
  const prob = inMora ? Math.max(0.9, predict(am.model, x)) : predict(am.model, x);
  const factors = FEATURES.map(([key, label], i) => ({ key, label, value: +x[i].toFixed(3), contribution: +(am.model.weights[i] * x[i]).toFixed(3) })).filter((f) => f.contribution > 0.05).sort((a, b) => b.contribution - a.contribution).slice(0, 3);
  return { contractId, prob: +prob.toFixed(4), band: band(prob), factors: factors.map((f) => ({ ...f, action: ACTIONS[f.key] })), modelId: am.id, calibrated: am.calibrated };
}
export function scoreAll(db, today) {
  const am = activeModel(db), out = [];
  for (const { id } of db.prepare("SELECT id FROM contracts WHERE status IN ('activo','en_mora')").all()) {
    const s = scoreContract(db, id, today, am); out.push(s);
    db.prepare(`INSERT INTO risk_last (contract_id,prob,band,factors,model_id,scored_on) VALUES (?,?,?,?,?,?) ON CONFLICT(contract_id) DO UPDATE SET prob=excluded.prob, band=excluded.band, factors=excluded.factors, model_id=excluded.model_id, scored_on=excluded.scored_on`)
      .run(id, s.prob, s.band, JSON.stringify(s.factors), am.id, today);
  }
  return { scored: out.length, alto: out.filter((s) => s.band === 'alto').length, medio: out.filter((s) => s.band === 'medio').length, calibrated: am.calibrated };
}

// ---- Salud de batería ----
export function sohStats(db, unitId) {
  const pts = db.prepare('SELECT odometer o, soh s, ts FROM telemetry WHERE unit_id=? AND soh IS NOT NULL AND odometer IS NOT NULL ORDER BY ts').all(unitId);
  if (!pts.length) return { soh: null, points: 0, degradationPer10kKm: null, kmTo80: null, alert: false };
  const last = pts.at(-1), span = pts.at(-1).o - pts[0].o; let slope = null;
  if (pts.length >= 5 && span >= 1000) {
    const n = pts.length, mx = pts.reduce((a, p) => a + p.o, 0) / n, my = pts.reduce((a, p) => a + p.s, 0) / n;
    const sxx = pts.reduce((a, p) => a + (p.o - mx) ** 2, 0), sxy = pts.reduce((a, p) => a + (p.o - mx) * (p.s - my), 0); slope = sxx ? sxy / sxx : null;
  }
  const deg = slope == null ? null : +(-slope * 10000).toFixed(2);
  return { soh: last.s, asOf: last.ts, points: pts.length, degradationPer10kKm: deg, kmTo80: deg && deg > 0 && last.s > 80 ? Math.round(((last.s - 80) / deg) * 10000) : null, alert: last.s < 80 };
}
export function sohAlerts(db) {
  let n = 0;
  for (const u of db.prepare('SELECT t.unit_id, t.soh, k.id cid FROM telemetry_last t LEFT JOIN contracts k ON k.unit_id=t.unit_id AND k.status IN (\'activo\',\'en_mora\',\'opcion_compra\') WHERE t.soh IS NOT NULL AND t.soh < 80').all())
    n += db.prepare('INSERT OR IGNORE INTO alerts (unit_id,contract_id,kind,severity,detail,dedupe_key) VALUES (?,?,?,?,?,?)').run(u.unit_id, u.cid ?? null, 'soh_bajo', 'media', JSON.stringify({ soh: u.soh }), `soh:${u.unit_id}`).changes;
  return n;
}

// ---- Valor residual (referencial) ----
export function residualValue({ listPrice, ageYears, km, soh = null }, p = {}) {
  const dep = p.annualDepreciation ?? 0.2, kmYear = p.kmPerYear ?? 20000;
  const base = listPrice * Math.pow(1 - dep, Math.max(0, ageYears)), kmAdj = 1 - clamp((km - kmYear * Math.max(0.25, ageYears)) / 200000, -0.05, 0.3);
  const sohAdj = soh == null ? 1 : clamp(0.6 + 0.4 * ((soh - 60) / 40), 0.6, 1.05);
  return { value: Math.round(base * kmAdj * sohAdj / 1000) * 1000, base: Math.round(base), kmAdj: +kmAdj.toFixed(3), sohAdj: +sohAdj.toFixed(3) };
}
export function unitResidual(db, cfg, unitId, today) {
  const u = db.prepare('SELECT u.*, v.price FROM units u JOIN vehicles v ON v.id=u.vehicle_id WHERE u.id=?').get(unitId); if (!u) return null;
  const k = db.prepare('SELECT start_date FROM contracts WHERE unit_id=? ORDER BY id LIMIT 1').get(unitId), start = k?.start_date ?? (u.year ? `${u.year}-07-01` : today);
  const age = Math.max(0, days(start, today) / 365), soh = sohStats(db, unitId).soh;
  return { unitId, listPrice: u.price, ageYears: +age.toFixed(2), km: u.odometer, soh, ...residualValue({ listPrice: u.price, ageYears: age, km: u.odometer, soh }, cfg.economics?.residual) };
}

// ---- TIR (XIRR) y economía por contrato ----
export function xirr(flows) {
  if (flows.length < 2 || !flows.some((f) => f.amount < 0) || !flows.some((f) => f.amount > 0)) return null;
  const t0 = flows[0].date, f = (r) => flows.reduce((s, x) => s + x.amount / Math.pow(1 + r, days(t0, x.date) / 365), 0);
  let lo = -0.9, hi = 5, flo = f(lo), fhi = f(hi); if (flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2, fm = f(mid); if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; } }
  return (lo + hi) / 2;
}
export function contractEconomics(db, cfg, contractId, today) {
  const c = db.prepare('SELECT c.*, u.odometer km, u.vin, u.plate FROM contracts c JOIN units u ON u.id=c.unit_id WHERE c.id=?').get(contractId); if (!c) return null;
  const ratio = cfg.economics?.unitCostRatio ?? 0.85, cost = Math.round(c.price * ratio);
  const ledger = db.prepare('SELECT type, entry_date d, amount FROM ledger WHERE contract_id=? ORDER BY entry_date, id').all(contractId);
  const received = ledger.filter((e) => e.type === 'pago'), receivedTotal = received.reduce((s, e) => s + e.amount, 0);
  const future = ledger.filter((e) => e.type === 'cargo' && e.d > today), futureTotal = future.reduce((s, e) => s + e.amount, 0);
  const endDate = dstr(D(c.start_date) + c.weeks * 7 * MS), offer = purchaseOffer({ commercialValue: c.price, discountPct: c.discount_pct, ea: c.purchase_ea });
  const age = Math.max(0, days(c.start_date, endDate) / 365), res = residualValue({ listPrice: c.price, ageYears: age, km: c.km, soh: sohStats(db, c.unit_id).soh }, cfg.economics?.residual);
  const maint = db.prepare("SELECT h.parts FROM handover_acts h JOIN appointments p ON p.id=h.appointment_id WHERE p.contract_id=?").all(contractId)
    .reduce((s, h) => s + JSON.parse(h.parts || '[]').filter((x) => x.coverage !== 'cliente').reduce((a, x) => a + (x.lineCost || 0), 0), 0);
  const reserve = Math.round((cfg.economics?.maintReservePerKm ?? 0) * Math.max(0, c.km)), costs = maint + reserve;
  const base = [{ date: c.start_date, amount: -cost }, ...received.map((e) => ({ date: e.d, amount: e.amount })), ...future.map((e) => ({ date: e.d, amount: e.amount })), { date: today, amount: -costs }];
  const flows = (terminal) => [...base, { date: endDate, amount: terminal }].filter((f) => f.amount !== 0).sort((a, b) => a.date.localeCompare(b.date));
  const kmDone = Math.max(0, c.km);
  return { contractId, plate: c.plate, vin: c.vin, listPrice: c.price, acquisitionCost: cost, received: receivedTotal, scheduledRemaining: futureTotal, maintenanceCost: maint, maintenanceReserve: reserve,
    costPerKm: kmDone > 0 ? Math.round(costs / kmDone) : null, km: kmDone, margin: receivedTotal + futureTotal + offer.price - cost - costs,
    irrPurchase: xirr(flows(offer.price)), irrRecovery: xirr(flows(res.value)), residualAtEnd: res.value, purchasePrice: offer.price, endDate,
    assumptions: { unitCostRatio: ratio, note: 'TIR nominal anual con flujos reales y proyectados; el costo de adquisición es un supuesto (UNIT_COST_RATIO) hasta cargar el costo real de compra' } };
}
export function fleetEconomics(db, cfg, today) {
  const rows = db.prepare("SELECT id FROM contracts WHERE status IN ('activo','en_mora','opcion_compra')").all().map((r) => contractEconomics(db, cfg, r.id, today));
  const sum = (k) => rows.reduce((s, r) => s + (r[k] || 0), 0), irrs = rows.filter((r) => r.irrPurchase != null);
  return { asOf: today, contracts: rows.length, totals: { acquisitionCost: sum('acquisitionCost'), received: sum('received'), scheduledRemaining: sum('scheduledRemaining'), maintenanceCost: sum('maintenanceCost'), margin: sum('margin') },
    irrPurchaseAvg: irrs.length ? irrs.reduce((s, r) => s + r.irrPurchase, 0) / irrs.length : null, rows };
}
