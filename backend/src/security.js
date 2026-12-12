// Antirrobo activo: geocercas, alertas y protocolo de hurto con paquete de evidencia para la denuncia.
// Solo opera con la autorización firmada «telemetria_antirrobo». NO existe ni se implementa inmovilización remota del vehículo (requiere
// respaldo contractual y legal específico y una pasarela certificada): la respuesta es alerta → verificación humana → denuncia → recuperación.
import { bad } from './lib.js';

export const hasAntitheft = (db, contractId) => !!db.prepare("SELECT 1 FROM consents co JOIN contracts c ON c.application_id=co.application_id WHERE c.id=? AND co.consent_id='telemetria_antirrobo'").get(contractId);
export const haversine = (a, b, c, d) => { const R = 6371000, r = (x) => x * Math.PI / 180, dl = r(c - a), dg = r(d - b), h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
const localHour = (iso) => (new Date(iso).getUTCHours() + 24 - 5) % 24;

// Geocerca de parqueadero tomada de la solicitud (lat/lng declarados y verificados con la selfie georreferenciada).
export function ensureGeofence(db, contractId, radius = 500) {
  const g = db.prepare("SELECT * FROM geofences WHERE contract_id=? AND kind='parqueadero' AND active=1").get(contractId); if (g) return g;
  const a = db.prepare('SELECT a.data FROM contracts c JOIN applications a ON a.id=c.application_id WHERE c.id=?').get(contractId); if (!a) return null;
  const p = JSON.parse(a.data).parqueadero; if (!Number.isFinite(p?.lat) || !Number.isFinite(p?.lng)) return null;
  const id = Number(db.prepare("INSERT INTO geofences (contract_id,name,kind,lat,lng,radius_m) VALUES (?,?,'parqueadero',?,?,?)").run(contractId, `Parqueadero: ${p.address ?? ''}`.slice(0, 120), p.lat, p.lng, radius).lastInsertRowid);
  return db.prepare('SELECT * FROM geofences WHERE id=?').get(id);
}
const raise = (db, u, kind, severity, detail, key) => db.prepare('INSERT OR IGNORE INTO alerts (unit_id,contract_id,kind,severity,detail,dedupe_key) VALUES (?,?,?,?,?,?)').run(u.id, u.cid ?? null, kind, severity, JSON.stringify(detail), key).changes;

// Evalúa lecturas nuevas (con ubicación) de una unidad con contrato y autorización.
export function evaluateReadings(db, cfg, unit, readings) {
  const c = db.prepare("SELECT id FROM contracts WHERE unit_id=? AND status IN ('activo','en_mora','opcion_compra') ORDER BY id DESC").get(unit.id);
  if (!c || !hasAntitheft(db, c.id)) return 0;
  const u = { id: unit.id, cid: c.id }, zoneKm = cfg.security?.zoneKm ?? 80, g = ensureGeofence(db, c.id); let n = 0;
  for (const r of readings.filter((x) => x.lat != null && x.lng != null)) {
    const day = r.ts.slice(0, 10), moving = (r.speed ?? 0) > 5;
    if (g && moving && localHour(r.ts) < 5 && haversine(g.lat, g.lng, r.lat, r.lng) > g.radius_m)
      n += raise(db, u, 'movimiento_nocturno', 'media', { ts: r.ts, lat: r.lat, lng: r.lng, speed: r.speed }, `noct:${unit.id}:${day}`);
    if (g && haversine(g.lat, g.lng, r.lat, r.lng) > zoneKm * 1000)
      n += raise(db, u, 'fuera_de_zona', 'alta', { ts: r.ts, lat: r.lat, lng: r.lng, km: Math.round(haversine(g.lat, g.lng, r.lat, r.lng) / 1000) }, `zona:${unit.id}:${day}`);
  }
  return n;
}
// Unidades con contrato activo y autorización sin telemetría reciente.
export function signalLossCheck(db, hours = 48, now = new Date()) {
  let n = 0; const day = now.toISOString().slice(0, 10), limit = new Date(now.getTime() - hours * 3600e3).toISOString();
  for (const c of db.prepare("SELECT c.id, c.unit_id, t.ts FROM contracts c LEFT JOIN telemetry_last t ON t.unit_id=c.unit_id WHERE c.status IN ('activo','en_mora')").all())
    if (hasAntitheft(db, c.id) && c.ts && c.ts < limit) n += raise(db, { id: c.unit_id, cid: c.id }, 'sin_senal', 'media', { lastSeen: c.ts, hours }, `senal:${c.unit_id}:${day}`);
  return n;
}

// ---- Protocolo de hurto ----
const FLOW = { sospecha: ['reportado', 'cerrado'], reportado: ['recuperado', 'cerrado'], recuperado: [], cerrado: [] };
const log = (db, id, who, action, detail) => db.prepare('INSERT INTO theft_log (theft_id,who,action,detail) VALUES (?,?,?,?)').run(id, who, action, detail ? String(detail).slice(0, 500) : null);
export function openTheft(db, { contractId, notes }, who) {
  const c = db.prepare('SELECT id, unit_id FROM contracts WHERE id=?').get(contractId); if (!c) throw bad('Contrato no encontrado', 404);
  if (db.prepare("SELECT 1 FROM theft_events WHERE contract_id=? AND status IN ('sospecha','reportado')").get(c.id)) throw bad('Ya hay un caso abierto para este contrato', 409);
  const id = Number(db.prepare('INSERT INTO theft_events (contract_id,unit_id,notes,opened_by) VALUES (?,?,?,?)').run(c.id, c.unit_id, String(notes ?? '').slice(0, 1000) || null, who).lastInsertRowid);
  log(db, id, who, 'apertura', notes); return theftView(db, id);
}
export function transitionTheft(db, id, { status, reportRef, note }, who) {
  const t = db.prepare('SELECT * FROM theft_events WHERE id=?').get(id); if (!t) throw bad('Caso no encontrado', 404);
  if (!FLOW[t.status]?.includes(status)) throw bad(`Transición no permitida: ${t.status} → ${status}`, 409);
  if (status === 'reportado' && !/^[A-Za-z0-9-]{5,40}$/.test(String(reportRef ?? ''))) throw bad('Para marcar como reportado indica el número de denuncia (5–40 caracteres)');
  if (status === 'cerrado' && String(note ?? '').trim().length < 5) throw bad('Indica el motivo del cierre');
  db.prepare("UPDATE theft_events SET status=?, report_ref=COALESCE(?, report_ref), updated_at=datetime('now'), closed_at=CASE WHEN ? IN ('recuperado','cerrado') THEN datetime('now') END WHERE id=?").run(status, reportRef ?? null, status, id);
  log(db, id, who, status, [reportRef, note].filter(Boolean).join(' · ')); return theftView(db, id);
}
export const theftView = (db, id) => {
  const t = db.prepare('SELECT t.*, u.plate, u.vin FROM theft_events t JOIN units u ON u.id=t.unit_id WHERE t.id=?').get(id);
  return t && { ...t, log: db.prepare('SELECT at, who, action, detail FROM theft_log WHERE theft_id=? ORDER BY id').all(id) };
};
// Paquete de evidencia: contrato, vehículo, ubicaciones de las últimas 24 h y alertas. Exige la autorización firmada; el acceso se audita en la ruta.
export function evidencePackage(db, id) {
  const t = theftView(db, id); if (!t) throw bad('Caso no encontrado', 404);
  if (!hasAntitheft(db, t.contract_id)) throw bad('El conductor no firmó la autorización de telemetría antirrobo: no hay ubicaciones disponibles', 409);
  const c = db.prepare('SELECT c.id, c.start_date, a.full_name holder, a.doc_number, a.phone FROM contracts c JOIN applications a ON a.id=c.application_id WHERE c.id=?').get(t.contract_id);
  const pts = db.prepare("SELECT ts, lat, lng, speed, odometer, soc FROM telemetry WHERE unit_id=? AND lat IS NOT NULL AND ts >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-24 hours') ORDER BY ts").all(t.unit_id);
  return { generatedAt: new Date().toISOString(), case: { id: t.id, status: t.status, reportRef: t.report_ref, openedAt: t.created_at }, vehicle: { plate: t.plate, vin: t.vin }, contract: c,
    lastKnown: db.prepare('SELECT ts, lat, lng, speed FROM telemetry_last WHERE unit_id=?').get(t.unit_id) ?? null, track24h: pts,
    alerts: db.prepare('SELECT kind, severity, detail, created_at FROM alerts WHERE unit_id=? ORDER BY id DESC LIMIT 20').all(t.unit_id).map((a) => ({ ...a, detail: JSON.parse(a.detail || 'null') })),
    notice: 'Documento para la denuncia ante la autoridad. Contiene datos personales y de ubicación: uso restringido a ese fin.' };
}
