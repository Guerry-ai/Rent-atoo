// Analítica predictiva: indicador de conducción, mantenimiento predictivo y reposición de repuestos justo a tiempo.
// Es un modelo heurístico y explicable (no aprendizaje automático): los umbrales y pesos son referenciales y deben calibrarse con datos reales.
import { maintenanceSchedule } from './routes/portal.js';
import { oemFor } from './oem.js';

export const DRIVING_EVENTS = ['frenada_brusca', 'aceleracion_brusca', 'curva_brusca', 'exceso_velocidad'];
const WEIGHT = { frenada_brusca: 3, aceleracion_brusca: 3, curva_brusca: 2, exceso_velocidad: 5 };
const TIPS = {
  frenada_brusca: 'Anticipa el tráfico y suelta el acelerador para usar el frenado regenerativo: reduce el desgaste de pastillas y llantas y alarga la autonomía.',
  aceleracion_brusca: 'Acelera de forma progresiva: las aceleraciones fuertes consumen más batería y desgastan llantas y suspensión.',
  curva_brusca: 'Reduce la velocidad antes de la curva: el giro brusco desgasta llantas y suspensión.',
  exceso_velocidad: 'Respeta los límites de velocidad: a más velocidad menos autonomía, más desgaste y mayor riesgo de comparendos y accidentes.',
};
const DEFAULT_KM_DAY = 60, MS = 864e5;
const addDays = (d, n) => new Date(Date.parse(d) + n * MS).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / MS);

export const hasConsent = (db, contractId, id = 'analitica_conduccion') =>
  !!db.prepare('SELECT 1 FROM consents co JOIN contracts c ON c.application_id=co.application_id WHERE c.id=? AND co.consent_id=?').get(contractId, id);

export function drivingScore(db, unitId, days = 30) {
  const rows = db.prepare("SELECT odometer, speed, events FROM telemetry WHERE unit_id=? AND ts >= strftime('%Y-%m-%dT%H:%M:%SZ','now',?)").all(unitId, `-${days} days`);
  const odo = rows.map((r) => r.odometer).filter((x) => x != null), km = odo.length ? Math.max(...odo) - Math.min(...odo) : 0;
  if (km < 30) return { score: null, level: null, km, reason: 'Datos insuficientes (se requieren al menos 30 km en el periodo)', events: {}, tips: [], wearFactor: 1 };
  const events = Object.fromEntries(DRIVING_EVENTS.map((e) => [e, 0]));
  for (const r of rows) for (const e of r.events ? JSON.parse(r.events) : []) if (e in events) events[e]++;
  const per100 = Object.fromEntries(DRIVING_EVENTS.map((e) => [e, +(events[e] / km * 100).toFixed(2)]));
  const penalty = DRIVING_EVENTS.reduce((s, e) => s + WEIGHT[e] * per100[e], 0);
  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  const tips = DRIVING_EVENTS.filter((e) => per100[e] >= 1).sort((a, b) => WEIGHT[b] * per100[b] - WEIGHT[a] * per100[a]).map((e) => ({ event: e, per100km: per100[e], tip: TIPS[e] }));
  return { score, level: score >= 80 ? 'bueno' : score >= 60 ? 'regular' : 'riesgo', km, days, events, per100km: per100, tips, wearFactor: +(1 + (100 - score) / 200).toFixed(2) };
}

export function kmPerDay(db, unit) {
  const r = db.prepare("SELECT MIN(ts) a, MAX(ts) b, MIN(odometer) o1, MAX(odometer) o2 FROM telemetry WHERE unit_id=? AND odometer IS NOT NULL AND ts >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 days')").get(unit.id);
  const span = r?.a ? (Date.parse(r.b) - Date.parse(r.a)) / MS : 0;
  if (span >= 3 && r.o2 > r.o1) return { kmPerDay: Math.round((r.o2 - r.o1) / span), confidence: 'media' };
  return { kmPerDay: DEFAULT_KM_DAY, confidence: 'baja' };
}

// Próximo mantenimiento por servicio del plan: lo que ocurra primero entre la fecha y los km (ajustados por desgaste según la conducción).
export function predictServices(db, contract, unit, today = new Date().toISOString().slice(0, 10)) {
  const { kmPerDay: rate, confidence } = kmPerDay(db, unit);
  const wear = hasConsent(db, contract.id) ? drivingScore(db, unit.id).wearFactor : 1;
  const odo = db.prepare('SELECT MAX(odometer) o FROM telemetry WHERE unit_id=?').get(unit.id).o ?? unit.odometer ?? 0;
  const lastKm = {};
  for (const a of db.prepare('SELECT h.odometer_out, h.odometer_in, h.services FROM handover_acts h JOIN appointments p ON p.id=h.appointment_id WHERE p.contract_id=? ORDER BY h.id').all(contract.id))
    for (const s of JSON.parse(a.services)) if (s.planId) lastKm[s.planId] = a.odometer_out ?? a.odometer_in ?? lastKm[s.planId];
  const next = new Map();
  for (const y of maintenanceSchedule(db, contract)) for (const it of y.items) if (it.status !== 'realizado' && !next.has(it.planId)) next.set(it.planId, it);
  return [...next.values()].map((it) => {
    let due = it.dueDate, by = 'fecha', kmDue = null;
    if (it.intervalKm) {
      kmDue = Math.round((lastKm[it.planId] ?? 0) + it.intervalKm / wear);
      const kmDate = addDays(today, Math.max(0, Math.ceil((kmDue - odo) / rate)));
      if (kmDate < due) { due = kmDate; by = 'kilometraje'; }
    }
    return { planId: it.planId, name: it.name, dueDate: due, dueBy: by, dueKm: kmDue, odometer: odo, daysLeft: daysBetween(today, due), kmPerDay: rate, confidence, wearFactor: wear };
  }).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

// Centro de servicio preferido: el del último agendamiento del contrato; si no, uno de la ciudad del conductor; si no, el primero activo.
export function preferredCenter(db, contractId, city) {
  const last = db.prepare("SELECT c.* FROM appointments p JOIN service_centers c ON c.id=p.center_id WHERE p.contract_id=? AND c.active=1 ORDER BY p.id DESC").get(contractId);
  if (last) return last;
  const all = db.prepare('SELECT * FROM service_centers WHERE active=1 ORDER BY id').all();
  return all.find((c) => city && c.city.toLowerCase() === String(city).toLowerCase()) || all[0] || null;
}

export function deliveryTarget(db, contractId, mode, centerId) {
  const c = db.prepare('SELECT c.*, a.data, a.phone, a.full_name FROM contracts c JOIN applications a ON a.id=c.application_id WHERE c.id=?').get(contractId);
  const d = JSON.parse(c.data || '{}'), dom = d.domicilio || {};
  if (mode === 'domicilio') return { mode, address: `${dom.address || ''}, ${dom.neighborhood || ''}, ${dom.city || ''}`.replace(/(, )+$/, ''), city: dom.city || null, contact: { name: c.full_name, phone: c.phone } };
  const ctr = (centerId && db.prepare('SELECT * FROM service_centers WHERE id=? AND active=1').get(centerId)) || preferredCenter(db, contractId, dom.city);
  if (!ctr) return null;
  return { mode: 'taller_aliado', centerId: ctr.id, center: ctr.name, city: ctr.city, address: ctr.address, contact: { name: ctr.name, phone: ctr.phone } };
}

const OPEN = "('solicitada','confirmada','enviada')";
// Pronóstico de repuestos: servicios que vencen en el horizonte, repuestos del plan compatibles con el vehículo (VIN), existencias e inbound.
export async function forecastParts(db, { horizon = 30, mode = 'taller_aliado', marketplace = null, defaultLead = 5, today = new Date().toISOString().slice(0, 10), centerFilter = null } = {}) {
  const lead = new Map(), leadOf = async (sku, oem) => {
    const lk = oem || sku; if (lead.has(lk)) return lead.get(lk);
    let v = defaultLead;
    if (marketplace) { try { const o = (await marketplace.search(oem || sku)).filter((x) => (oem ? x.oem === oem : x.sku === sku) && Number.isFinite(x.leadDays)); if (o.length) v = Math.min(...o.map((x) => x.leadDays)); } catch { /* usa el plazo por defecto */ } }
    lead.set(lk, v); return v;
  };
  const reserved = new Map(), out = [];
  const contracts = db.prepare("SELECT c.*, u.vin, u.plate, u.id uid, u.odometer, u.vehicle_id FROM contracts c JOIN units u ON u.id=c.unit_id WHERE c.status IN ('activo','en_mora') ORDER BY c.id").all();
  for (const c of contracts) {
    if (!hasConsent(db, c.id)) { continue; }
    const unit = { id: c.uid, odometer: c.odometer };
    for (const sv of predictServices(db, c, unit, today)) {
      if (sv.daysLeft > horizon) continue;
      const dest = deliveryTarget(db, c.id, mode, null); if (!dest) continue;
      if (centerFilter && dest.centerId !== centerFilter) continue;
      const parts = db.prepare('SELECT p.*, pp.qty FROM plan_parts pp JOIN parts p ON p.id=pp.part_id JOIN part_vehicles pv ON pv.part_id=p.id AND pv.vehicle_id=? WHERE pp.plan_id=? AND p.active=1').all(c.vehicle_id, sv.planId);
      for (const p of parts) {
        const key = `${c.uid}:${p.id}:${sv.dueDate}`, ctr = dest.centerId ?? preferredCenter(db, c.id, null)?.id;
        const stock = ctr ? (db.prepare('SELECT qty FROM part_stock WHERE part_id=? AND center_id=?').get(p.id, ctr)?.qty ?? 0) : 0;
        const inbound = ctr ? db.prepare(`SELECT COALESCE(SUM(qty),0) q FROM part_orders WHERE part_id=? AND center_id=? AND status IN ${OPEN}`).get(p.id, ctr).q : 0;
        const rk = `${p.id}:${ctr}`, taken = reserved.get(rk) || 0, avail = Math.max(0, stock + inbound - taken);
        const ordered = db.prepare('SELECT id,status FROM part_orders WHERE forecast_key=?').get(key);
        const covered = Math.min(avail, p.qty); reserved.set(rk, taken + covered);
        const o = oemFor(db, c.vin, p.id), shortfall = ordered ? 0 : p.qty - covered, leadDays = await leadOf(p.sku, o?.oem);
        out.push({ key, contractId: c.id, vin: c.vin, plate: c.plate, service: sv.name, dueDate: sv.dueDate, dueBy: sv.dueBy, partId: p.id, sku: p.sku, oem: o?.oem ?? null, oemVerified: o?.verified ?? false, orderable: !!o, part: p.name, qty: p.qty, stock, inbound, shortfall,
          orderBy: addDays(sv.dueDate, -(leadDays + 2)), leadDays, delivery: dest, centerId: ctr ?? null, order: ordered ?? null, confidence: sv.confidence });
      }
    }
  }
  return out.sort((a, b) => a.orderBy.localeCompare(b.orderBy));
}
