import { Router } from 'express';
import { bad, wrap } from '../lib.js';
import { allow, auditor } from './auth.js';
import { SLOTS } from '../slots.js';
import { actView } from '../acts.js';
import { indexAct } from '../kb.js';
import { scopeCenter, moveStock, warrantyFor } from './parts.js';

export function inspectionView(db, id, fileUrl) {
  const i = db.prepare('SELECT i.*, u.plate, u.vin FROM inspections i JOIN units u ON u.id=i.unit_id WHERE i.id=?').get(id);
  if (!i) return null;
  const media = db.prepare('SELECT m.slot, f.id file_id, f.mime, f.created_at FROM inspection_media m JOIN files f ON f.id=m.file_id WHERE m.inspection_id=?').all(id);
  const by = Object.fromEntries(media.map((m) => [m.slot, { fileId: m.file_id, mime: m.mime, url: fileUrl(m.file_id), at: m.created_at }]));
  return { ...i, slots: SLOTS.map((s) => ({ ...s, media: by[s.id] || null })), missing: SLOTS.filter((s) => !by[s.id]).map((s) => s.id) };
}

export function fleetRoutes({ db, cfg, uploader, fileUrl, saveFile, removeFile }) {
  const r = Router(), audit = auditor(db), INS = allow('inspector', 'servicio'), SV = allow('servicio');
  r.get('/slots', (req, res) => res.json(SLOTS));
  const who = (req) => req.user.name;

  // ---- Inspecciones ----
  r.post('/inspections', INS, wrap((req, res) => {
    const b = req.body || {};
    const u = db.prepare('SELECT * FROM units WHERE id=?').get(Number(b.unitId));
    if (!u) throw bad('Unidad no encontrada', 404);
    if (!['entrada', 'salida'].includes(b.kind)) throw bad('Tipo debe ser entrada o salida');
    const contract = b.contractId ? db.prepare('SELECT id FROM contracts WHERE id=? AND unit_id=?').get(Number(b.contractId), u.id) : null;
    if (b.contractId && !contract) throw bad('Contrato no corresponde a la unidad');
    if (b.kind === 'salida' && contract && !db.prepare('SELECT signed_at FROM contracts WHERE id=?').get(contract.id).signed_at)
      throw bad('El contrato debe estar firmado con DocuSign antes de entregar el vehículo', 409);
    const id = db.prepare('INSERT INTO inspections (unit_id,contract_id,kind,odometer,notes,inspector) VALUES (?,?,?,?,?,?)')
      .run(u.id, contract?.id ?? null, b.kind, Number.isInteger(b.odometer) ? b.odometer : null, String(b.notes ?? '').slice(0, 1000) || null, who(req)).lastInsertRowid;
    audit(req, 'abrir_inspeccion', 'inspection', id, `${b.kind} unidad ${u.id}`);
    res.status(201).json({ id: Number(id) });
  }));

  r.get('/inspections/:id', wrap((req, res) => {
    const v = inspectionView(db, Number(req.params.id), fileUrl);
    if (!v) throw bad('No encontrada', 404);
    res.json(v);
  }));

  r.post('/inspections/:id/media', INS, uploader.single, wrap(async (req, res) => {
    const i = db.prepare('SELECT * FROM inspections WHERE id=?').get(Number(req.params.id));
    const slot = SLOTS.find((s) => s.id === req.body?.slot);
    if (!i || i.status !== 'abierta' || !slot) { uploader.discard(req.file); throw bad(!slot ? 'Slot inválido' : 'Inspección no disponible', i ? 409 : 404); }
    const stored = await uploader.store(req.file, [slot.type]);
    const old = db.prepare('SELECT file_id FROM inspection_media WHERE inspection_id=? AND slot=?').get(i.id, slot.id);
    db.prepare('DELETE FROM inspection_media WHERE inspection_id=? AND slot=?').run(i.id, slot.id);
    if (old) removeFile(old.file_id);
    const fid = saveFile({ ownerType: 'inspection', ownerId: i.id, kind: slot.id, stored, meta: { by: who(req), capturedAt: String(req.body.capturedAt || '').slice(0, 40) } });
    db.prepare('INSERT INTO inspection_media (inspection_id,slot,file_id) VALUES (?,?,?)').run(i.id, slot.id, fid);
    res.status(201).json({ fileId: fid, slot: slot.id });
  }));

  r.post('/inspections/:id/complete', INS, wrap((req, res) => {
    const v = inspectionView(db, Number(req.params.id), fileUrl);
    if (!v) throw bad('No encontrada', 404);
    if (v.status !== 'abierta') throw bad('Ya cerrada', 409);
    if (v.missing.length) throw bad(`Faltan evidencias: ${v.missing.join(', ')}`);
    db.prepare("UPDATE inspections SET status='completa', completed_at=datetime('now'), notes=COALESCE(?,notes), odometer=COALESCE(?,odometer) WHERE id=?")
      .run(String(req.body?.notes ?? '').slice(0, 1000) || null, Number.isInteger(req.body?.odometer) ? req.body.odometer : null, v.id);
    if (Number.isInteger(req.body?.odometer)) db.prepare('UPDATE units SET odometer=? WHERE id=?').run(req.body.odometer, v.unit_id);
    audit(req, 'cerrar_inspeccion', 'inspection', v.id);
    res.json({ ok: true });
  }));

  r.get('/units/:id/inspections', wrap((req, res) => {
    const ids = db.prepare('SELECT id FROM inspections WHERE unit_id=? ORDER BY id DESC').all(Number(req.params.id));
    res.json(ids.map((x) => inspectionView(db, x.id, fileUrl)));
  }));

  // ---- Centros de servicio, agenda y actas ----
  r.get('/service-centers', wrap((req, res) => res.json(db.prepare('SELECT * FROM service_centers ORDER BY name').all())));
  r.post('/service-centers', SV, wrap((req, res) => {
    const b = req.body || {};
    if (!String(b.name || '').trim() || !String(b.city || '').trim() || !String(b.address || '').trim()) throw bad('Nombre, ciudad y dirección requeridos');
    const id = db.prepare('INSERT INTO service_centers (name,city,address,phone,capacity) VALUES (?,?,?,?,?)')
      .run(b.name.trim(), b.city.trim(), b.address.trim(), b.phone ?? null, Math.max(1, Number(b.capacity) || 2)).lastInsertRowid;
    res.status(201).json({ id: Number(id) });
  }));

  r.get('/appointments', allow('servicio', 'analista'), wrap((req, res) => { const sc = scopeCenter(req); res.json(db.prepare(
    `SELECT p.*, sc.name center, a.full_name, u.plate, u.vehicle_id, h.id act_id FROM appointments p
     JOIN service_centers sc ON sc.id=p.center_id JOIN contracts c ON c.id=p.contract_id JOIN applications a ON a.id=c.application_id
     JOIN units u ON u.id=c.unit_id LEFT JOIN handover_acts h ON h.appointment_id=p.id ${sc ? 'WHERE p.center_id=?' : ''} ORDER BY p.scheduled_at DESC`).all(...(sc ? [sc] : []))); }));

  r.patch('/appointments/:id', SV, wrap((req, res) => {
    if (!['programada', 'en_taller', 'cancelada'].includes(req.body?.status)) throw bad('Estado inválido');
    const sc = scopeCenter(req);
    const x = db.prepare(`UPDATE appointments SET status=? WHERE id=? AND status<>'completada' ${sc ? 'AND center_id=' + Number(sc) : ''}`).run(req.body.status, Number(req.params.id));
    if (!x.changes) throw bad('No encontrada o ya completada', 404);
    res.json({ ok: true });
  }));

  r.post('/appointments/:id/act', SV, wrap((req, res) => {
    const p = db.prepare('SELECT p.*, c.unit_id, c.start_date, u.vehicle_id, u.odometer FROM appointments p JOIN contracts c ON c.id=p.contract_id JOIN units u ON u.id=c.unit_id WHERE p.id=?').get(Number(req.params.id));
    if (!p || (scopeCenter(req) && scopeCenter(req) !== p.center_id)) throw bad('Cita no encontrada', 404);
    if (p.status === 'cancelada') throw bad('Cita cancelada', 409);
    const b = req.body || {};
    const services = (Array.isArray(b.services) ? b.services : []).map((s) => ({
      name: String(s.name || '').trim().slice(0, 150), notes: String(s.notes || '').slice(0, 300), planId: Number(s.planId) || null, cost: Math.max(0, Number(s.cost) || 0) })).filter((s) => s.name);
    if (!services.length) throw bad('Registra al menos un servicio efectuado');
    const km = (v) => (v == null || v === '' ? null : Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : (() => { throw bad('Kilometraje inválido'); })());
    const pct = (v) => (v == null || v === '' ? null : Number(v) >= 0 && Number(v) <= 100 ? Math.round(Number(v)) : (() => { throw bad('Batería debe ser 0–100'); })());
    const out = km(b.odometerOut), inn = km(b.odometerIn);
    if (inn != null && out != null && out < inn) throw bad('Odómetro de salida menor al de entrada');
    // Repuestos consumidos: compatibles con el modelo, con stock en el centro y, si es garantía, dentro de la garantía del contrato.
    const used = []; const need = new Map();
    for (const x of Array.isArray(b.parts) ? b.parts : []) {
      const part = db.prepare('SELECT * FROM parts WHERE id=? AND active=1').get(Number(x.partId)), qty = Number(x.qty);
      if (!part || !Number.isInteger(qty) || qty < 1 || qty > 100) throw bad('Repuesto o cantidad inválidos');
      if (!db.prepare('SELECT 1 FROM part_vehicles WHERE part_id=? AND vehicle_id=?').get(part.id, p.vehicle_id)) throw bad(`${part.name} no es compatible con este vehículo`);
      const coverage = ['garantia', 'mantenimiento', 'cliente'].includes(x.coverage) ? x.coverage : (() => { throw bad('Cobertura: garantia, mantenimiento o cliente'); })();
      if (coverage === 'garantia') { const w = warrantyFor(part, p, Math.max(p.odometer, out ?? 0)); if (!w?.inWarranty) throw bad(`${part.name} está fuera de garantía para este contrato (cobrar como "cliente")`, 409); }
      used.push({ partId: part.id, sku: part.sku, name: part.name, qty, coverage, unitCost: part.unit_cost, lineCost: coverage === 'cliente' ? part.unit_cost * qty : 0 });
      need.set(part.id, (need.get(part.id) || 0) + qty);
    }
    db.exec('BEGIN');
    try {
      const id = Number(db.prepare(`INSERT INTO handover_acts (appointment_id,odometer_in,odometer_out,battery_in,battery_out,services,observations,delivered_by,received_by,parts)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(p.id, inn, out, pct(b.batteryIn), pct(b.batteryOut), JSON.stringify(services),
        String(b.observations ?? '').slice(0, 2000) || null, String(b.deliveredBy || who(req)).slice(0, 80), String(b.receivedBy ?? '').slice(0, 80) || null, JSON.stringify(used)).lastInsertRowid);
      for (const u of used) moveStock(db, u.partId, p.center_id, -u.qty, u.coverage === 'garantia' ? 'consumo_garantia' : u.coverage === 'cliente' ? 'consumo_cliente' : 'consumo_mantenimiento', req.user.email, { ref: `acta:${id}` });
      db.prepare("UPDATE appointments SET status='completada' WHERE id=?").run(p.id);
      if (out != null) db.prepare('UPDATE units SET odometer=MAX(odometer,?) WHERE id=?').run(out, p.unit_id);
      db.exec('COMMIT');
      try { indexAct(db, actView(db, id)); } catch { /* el índice no debe impedir el acta */ }
      audit(req, 'crear_acta', 'act', id, `cita ${p.id}${used.length ? `, ${used.length} repuestos` : ''}`);
      res.status(201).json({ id });
    } catch (e) { db.exec('ROLLBACK'); if (/UNIQUE constraint failed: handover_acts/.test(e.message)) throw bad('La cita ya tiene acta', 409); throw e; }
  }));

  r.get('/acts/:id', wrap((req, res) => {
    const a = actView(db, Number(req.params.id));
    if (!a) throw bad('No encontrada', 404);
    res.json(a);
  }));

  r.get('/maintenance-plan', wrap((req, res) => res.json(db.prepare('SELECT * FROM maintenance_plan ORDER BY interval_months, id').all())));
  return r;
}
