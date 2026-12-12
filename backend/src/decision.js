// Aprobación asistida: motor de reglas + biometría/liveness. Nunca rechaza automáticamente: lo que no cumple pasa a revisión humana con los motivos.
// Con AUTO_APPROVE=1 solo aprueba cuando TODAS las verificaciones están sin hallazgos y las reglas se cumplen.
import { logEvent } from './integrations.js';

export const DEFAULT_RULES = { minAvgRating: 4.5, minTrips: 300, minMonthsActive: 6, licenseMonthsLeft: 6 };

// Contrato esperado: POST {CHECKS_API_URL}/biometric {docNumber, fullName, selfieUrl, idFrontUrl} → {match:boolean, liveness:boolean, score?, reportRef?} (URLs firmadas de 15 min)
export function makeBiometric(cfg, db, fileUrl) {
  const c = cfg.checks; if (!c?.url || !c.apiKey) return null;
  return async (app, files) => {
    const abs = (u) => `${cfg.baseUrl}${u}`;
    const res = await fetch(`${c.url.replace(/\/$/, '')}/biometric`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${c.apiKey}` }, signal: AbortSignal.timeout(30000),
      body: JSON.stringify({ docNumber: app.doc_number, fullName: app.full_name, selfieUrl: abs(fileUrl(files.selfie)), idFrontUrl: abs(fileUrl(files.idFront)) }) }).catch(() => null);
    if (!res?.ok) { logEvent(db, { provider: 'biometria', direction: 'out', kind: 'liveness', status: 'error', ref: String(app.id), detail: res ? `HTTP ${res.status}` : 'sin conexión' }); return { status: 'error' }; }
    const j = await res.json().catch(() => ({})); logEvent(db, { provider: 'biometria', direction: 'out', kind: 'liveness', ref: String(app.id), detail: `match=${j.match} liveness=${j.liveness}` });
    return { status: j.match === true && j.liveness === true ? 'ok' : 'falla', score: j.score ?? null, reportRef: j.reportRef ?? null };
  };
}

export async function evaluateApplication(ctx, appId, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const { db, cfg } = ctx, a = db.prepare('SELECT * FROM applications WHERE id=?').get(appId);
  if (!a || !['enviada', 'en_revision'].includes(a.status)) return null;
  const rules = { ...DEFAULT_RULES, ...cfg.decision?.rules }, reasons = [], passed = [], d = JSON.parse(a.data);
  const checks = db.prepare('SELECT type,category,status FROM checks WHERE application_id=?').all(appId), st = (t) => checks.find((c) => c.type === t)?.status;
  // Biometría: si hay proveedor y el check de identidad sigue pendiente, se intenta resolver automáticamente
  if (ctx.biometric && st('identidad') === 'pendiente') {
    const f = (k) => db.prepare("SELECT id FROM files WHERE owner_type='application' AND owner_id=? AND kind=? ORDER BY id DESC").get(appId, k)?.id;
    const files = { selfie: f('selfie_identidad'), idFront: f('cedula_frente') };
    if (files.selfie && files.idFront) {
      const r = await ctx.biometric(a, files);
      if (r.status === 'ok') db.prepare("UPDATE checks SET status='sin_hallazgos', notes=?, report_ref=?, checked_by='biometria', checked_at=datetime('now') WHERE application_id=? AND type='identidad'").run(`Coincidencia facial y prueba de vida (puntaje ${r.score ?? 'n/d'})`, r.reportRef, appId);
      else if (r.status === 'falla') db.prepare("UPDATE checks SET notes=?, checked_by='biometria', checked_at=datetime('now') WHERE application_id=? AND type='identidad'").run('La biometría no confirmó coincidencia/prueba de vida: revisar manualmente', appId);
    }
  }
  const now = db.prepare('SELECT type,category,status FROM checks WHERE application_id=?').all(appId), s2 = (t) => now.find((c) => c.type === t)?.status;
  for (const c of now.filter((x) => x.category === 'externa')) (c.status === 'sin_hallazgos' ? passed : reasons).push(c.status === 'sin_hallazgos' ? `${c.type} sin hallazgos` : `${c.type}: ${c.status}`);
  if (s2('identidad') === 'sin_hallazgos') passed.push('identidad verificada'); else reasons.push(`identidad: ${s2('identidad') ?? 'sin verificación'}`);
  const apps = d.apps?.apps ?? [], trips = apps.reduce((s, x) => s + (x.trips || 0), 0), months = Math.max(0, ...apps.map((x) => x.monthsActive || 0)), avg = trips ? apps.reduce((s, x) => s + x.rating * (x.trips || 0), 0) / trips : 0;
  (avg >= rules.minAvgRating ? passed : reasons).push(`calificación ponderada ${avg.toFixed(2)} (mín. ${rules.minAvgRating})`);
  (trips >= rules.minTrips ? passed : reasons).push(`viajes ${trips} (mín. ${rules.minTrips})`);
  (months >= rules.minMonthsActive ? passed : reasons).push(`antigüedad ${months} meses (mín. ${rules.minMonthsActive})`);
  const lic = d.personal?.licenseExpiry; (lic && lic >= new Date(Date.parse(today) + rules.licenseMonthsLeft * 30.44 * 864e5).toISOString().slice(0, 10) ? passed : reasons).push(`vencimiento de licencia ${lic ?? 'n/d'} (mín. ${rules.licenseMonthsLeft} meses de vigencia)`);
  if (now.some((c) => c.status === 'con_hallazgos')) reasons.push('hay verificaciones con hallazgos');
  const manualPending = now.filter((c) => c.category === 'manual' && c.status !== 'sin_hallazgos').map((c) => c.type);
  if (manualPending.length) reasons.push(`verificaciones manuales pendientes: ${manualPending.join(', ')}`);
  const decision = reasons.length ? 'revision_manual' : 'aprobable';
  db.prepare("UPDATE applications SET auto_decision=?, auto_reasons=?, auto_decided_at=datetime('now') WHERE id=?").run(decision, JSON.stringify({ reasons, passed }), appId);
  let approved = false;
  if (decision === 'aprobable' && cfg.decision?.autoApprove) { db.prepare("UPDATE applications SET status='aprobada', review_note='Aprobación automática por reglas (sin hallazgos)', updated_at=datetime('now') WHERE id=?").run(appId); approved = true; }
  db.prepare('INSERT INTO audit (user_email,action,entity,entity_id,detail) VALUES (?,?,?,?,?)').run('sistema', 'decision_automatica', 'application', String(appId), `${decision}${approved ? ' (aprobada)' : ''}`);
  return { applicationId: appId, decision, approved, reasons, passed };
}
export function decisionStats(db) {
  const rows = db.prepare("SELECT status, auto_decision d, submitted_at s, updated_at u, auto_decided_at ad FROM applications WHERE status<>'borrador'").all();
  const hrs = rows.filter((r) => r.status === 'aprobada' && r.s).map((r) => (Date.parse(r.u.replace(' ', 'T') + 'Z') - Date.parse(r.s.replace(' ', 'T') + 'Z')) / 36e5).sort((a, b) => a - b);
  const q = db.prepare("SELECT id, full_name, status, auto_reasons, auto_decided_at FROM applications WHERE auto_decision='revision_manual' AND status IN ('enviada','en_revision') ORDER BY id").all().map((r) => ({ ...r, ...JSON.parse(r.auto_reasons || '{}'), auto_reasons: undefined }));
  return { evaluated: rows.filter((r) => r.d).length, aprobable: rows.filter((r) => r.d === 'aprobable').length, revisionManual: rows.filter((r) => r.d === 'revision_manual').length,
    medianHoursToApproval: hrs.length ? +hrs[Math.floor(hrs.length / 2)].toFixed(2) : null, queue: q };
}
