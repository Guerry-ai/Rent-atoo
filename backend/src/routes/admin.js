import { Router } from 'express';
import { bad, wrap, sha256, newToken } from '../lib.js';
import { allow, auditor } from './auth.js';
import { eraseApplication, runRetention } from '../retention.js';
import { createCharges, today, addDays, statement } from '../finance.js';
import { evaluateApplication } from '../decision.js';
import { purchaseSchedule, PURCHASE_TERMS } from '../calc.js';

const APP_STATUS = ['en_revision', 'aprobada', 'rechazada'];
const CHECK_STATUS = ['pendiente', 'sin_hallazgos', 'con_hallazgos', 'error'];
export const OFFICIAL = {
  antecedentes_judiciales: 'https://antecedentes.policia.gov.co:7005/WebJudicial/',
  procuraduria: 'https://www.procuraduria.gov.co/Pages/Generacion-de-antecedentes.aspx',
  contraloria: 'https://www.contraloria.gov.co/',
  simit: 'https://www.fcm.org.co/simit/',
};

export function adminRoutes(ctx) {
  const { db, cfg, fileUrl, provider, removeFile } = ctx;
  const r = Router(), audit = auditor(db), AN = allow('analista');
  r.get('/applications', AN, wrap((req, res) => res.json(db.prepare(
    `SELECT a.id,a.status,a.full_name,a.doc_number,a.phone,a.weeks,a.weekly_payment,a.down_payment,a.created_at,a.submitted_at,v.model vehicle,
      (SELECT COUNT(*) FROM checks c WHERE c.application_id=a.id AND c.status='pendiente') pending_checks,
      (SELECT COUNT(*) FROM checks c WHERE c.application_id=a.id AND c.status='con_hallazgos') flagged
     FROM applications a JOIN vehicles v ON v.id=a.vehicle_id WHERE a.status<>'borrador' ORDER BY a.id DESC`).all())));

  r.get('/applications/:id', AN, wrap((req, res) => {
    const a = db.prepare('SELECT a.*, v.model vehicle FROM applications a JOIN vehicles v ON v.id=a.vehicle_id WHERE a.id=?').get(Number(req.params.id));
    if (!a) throw bad('No encontrada', 404);
    const files = db.prepare("SELECT id,kind,mime,meta,sha256,created_at FROM files WHERE owner_type='application' AND owner_id=?").all(a.id)
      .map((f) => ({ ...f, meta: JSON.parse(f.meta), url: fileUrl(f.id) }));
    audit(req, 'ver_solicitud', 'application', a.id);
    const { token_hash, ...rest } = a;
    res.json({ ...rest, data: JSON.parse(a.data), files,
      consents: db.prepare('SELECT consent_id,text_version,text_sha256,signature_name,ip,accepted_at,envelope_id FROM consents WHERE application_id=?').all(a.id),
      checks: db.prepare('SELECT * FROM checks WHERE application_id=? ORDER BY id').all(a.id).map((c) => ({ ...c, officialUrl: OFFICIAL[c.type] || null })),
      signature: db.prepare('SELECT envelope_id,status,doc_sha256,text_version,simulated,created_at,completed_at FROM signatures WHERE application_id=? ORDER BY id DESC').get(a.id) || null,
      contract: db.prepare('SELECT id,unit_id,start_date,status FROM contracts WHERE application_id=?').get(a.id) || null });
  }));

  // Ejecuta proveedores integrados; sin proveedor configurado la verificación queda pendiente para revisión manual.
  r.post('/applications/:id/checks/run', AN, wrap(async (req, res) => {
    const a = db.prepare('SELECT * FROM applications WHERE id=?').get(Number(req.params.id));
    if (!a || a.status === 'borrador') throw bad('No encontrada', 404);
    const out = [];
    for (const c of db.prepare("SELECT * FROM checks WHERE application_id=? AND category='externa' AND status='pendiente'").all(a.id)) {
      const p = await provider(c.type, { checkId: c.id, docType: JSON.parse(a.data).personal.docType, docNumber: a.doc_number, fullName: a.full_name });
      if (p) { db.prepare("UPDATE checks SET status=?,notes=?,report_ref=?,checked_by='proveedor',checked_at=datetime('now') WHERE id=?").run(p.status, p.notes ?? null, p.reportRef ?? null, c.id); out.push({ type: c.type, status: p.status }); }
      else out.push({ type: c.type, status: 'pendiente', note: 'Sin proveedor configurado: verificación manual' });
    }
    await evaluateApplication(ctx, a.id).catch((e) => console.error('decisión automática:', e.message));
    res.json(out);
  }));

  r.patch('/checks/:id', AN, wrap((req, res) => {
    const { status, notes, reportRef } = req.body || {};
    if (!CHECK_STATUS.includes(status)) throw bad('Estado inválido');
    if (status === 'con_hallazgos' && !String(notes || '').trim()) throw bad('Describe los hallazgos');
    const x = db.prepare("UPDATE checks SET status=?,notes=?,report_ref=?,checked_by=?,checked_at=datetime('now') WHERE id=?")
      .run(status, String(notes ?? '').slice(0, 2000) || null, String(reportRef ?? '').slice(0, 100) || null, req.user.email, Number(req.params.id));
    audit(req, 'verificacion', 'check', req.params.id, status);
    if (!x.changes) throw bad('No encontrada', 404);
    res.json({ ok: true });
  }));

  r.patch('/applications/:id', AN, wrap((req, res) => {
    const { status, note } = req.body || {};
    if (!APP_STATUS.includes(status)) throw bad(`Estado válido: ${APP_STATUS.join(', ')}`);
    const a = db.prepare('SELECT * FROM applications WHERE id=?').get(Number(req.params.id));
    if (!a || !['enviada', 'en_revision', 'aprobada', 'rechazada'].includes(a.status)) throw bad('No editable', 409);
    if (status === 'aprobada') {
      const open = db.prepare("SELECT type,status FROM checks WHERE application_id=? AND (status IN ('pendiente','error') OR (status='con_hallazgos'))").all(a.id);
      if (open.length && !(req.body.override && String(note || '').trim().length >= 10))
        throw bad(`Verificaciones sin resolver: ${open.map((o) => `${o.type}(${o.status})`).join(', ')}. Para aprobar igualmente envía override=true y una justificación (≥10 caracteres).`, 409);
    }
    db.prepare("UPDATE applications SET status=?,review_note=?,updated_at=datetime('now') WHERE id=?").run(status, String(note ?? '').slice(0, 2000) || null, a.id);
    audit(req, 'decision_solicitud', 'application', a.id, `${status}${req.body.override ? ' (override)' : ''}: ${note || ''}`);
    res.json({ ok: true });
  }));

  // Unidades físicas
  r.get('/units', wrap((req, res) => res.json(db.prepare('SELECT u.*, v.model FROM units u JOIN vehicles v ON v.id=u.vehicle_id ORDER BY u.id').all())));
  r.post('/units', AN, wrap((req, res) => {
    const b = req.body || {}, vin = String(b.vin || '').toUpperCase(), plate = String(b.plate || '').toUpperCase();
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw bad('VIN inválido (17 caracteres)');
    if (!/^[A-Z]{3}\d{2}[A-Z\d]$/.test(plate)) throw bad('Placa inválida');
    if (!db.prepare('SELECT 1 FROM vehicles WHERE id=?').get(Number(b.vehicleId))) throw bad('Modelo no encontrado', 404);
    try {
      const id = db.prepare('INSERT INTO units (vehicle_id,vin,plate,color,year,odometer) VALUES (?,?,?,?,?,?)')
        .run(Number(b.vehicleId), vin, plate, b.color ?? null, Number(b.year) || null, Number(b.odometer) || 0).lastInsertRowid;
      audit(req, 'crear_unidad', 'unit', id, plate);
      res.status(201).json({ id: Number(id) });
    } catch (e) { if (/UNIQUE/.test(e.message)) throw bad('VIN o placa ya registrados', 409); throw e; }
  }));

  // Contrato: convierte solicitud aprobada en contrato y genera el estado de cuenta (cargos semanales).
  r.post('/applications/:id/contract', AN, wrap((req, res) => {
    const a = db.prepare('SELECT * FROM applications WHERE id=?').get(Number(req.params.id));
    if (!a || a.status !== 'aprobada') throw bad('La solicitud debe estar aprobada', 409);
    const u = db.prepare('SELECT * FROM units WHERE id=?').get(Number(req.body?.unitId));
    if (!u || u.vehicle_id !== a.vehicle_id) throw bad('Unidad inválida para el modelo solicitado');
    if (u.status !== 'disponible') throw bad('Unidad no disponible', 409);
    const start = String(req.body?.startDate || today());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw bad('Fecha inválida');
    const token = newToken();
    db.exec('BEGIN');
    try {
      const cid = Number(db.prepare(`INSERT INTO contracts (application_id,unit_id,token_hash,price,down_payment,weeks,weekly_payment,annual_rate,discount_pct,purchase_ea,start_date)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(a.id, u.id, sha256(token), a.price, 0, a.weeks, a.weekly_payment, a.annual_rate, a.discount_pct, a.annual_rate, start).lastInsertRowid);
      createCharges(db, cid, start, a.weeks, a.weekly_payment);
      db.prepare("UPDATE units SET status='asignada' WHERE id=?").run(u.id);
      db.prepare('UPDATE vehicles SET stock=MAX(stock-1,0) WHERE id=?').run(a.vehicle_id);
      db.prepare("UPDATE applications SET status='contrato' WHERE id=?").run(a.id);
      db.exec('COMMIT');
      audit(req, 'crear_contrato', 'contract', cid);
      const portal = `${cid}.${token}`;
      res.status(201).json({ contractId: cid, portalToken: portal, portalUrl: `${cfg.baseUrl}/portal.html?t=${portal}` });
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }));

  r.get('/contracts/:id/documents', AN, wrap((req, res) => {
    audit(req, 'ver_documentos_contrato', 'contract', req.params.id);
    res.json(db.prepare("SELECT id,kind FROM files WHERE owner_type='contract' AND owner_id=?").all(Number(req.params.id)).map((f) => ({ kind: f.kind, url: fileUrl(f.id) })));
  }));
  r.get('/contracts', AN, wrap((req, res) => res.json(db.prepare(
    `SELECT c.id,c.start_date,c.status,c.weekly_payment,c.signed_at,a.full_name,a.phone,u.plate,u.id unit_id FROM contracts c
     JOIN applications a ON a.id=c.application_id JOIN units u ON u.id=c.unit_id ORDER BY c.id DESC`).all())));

  // Ejercer la opción de compra: requiere canon pagado en su totalidad y sin mora; genera las cuotas mensuales.
  r.post('/contracts/:id/purchase-option', AN, wrap((req, res) => {
    const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(Number(req.params.id));
    if (!c) throw bad('Contrato no encontrado', 404);
    const months = Number(req.body?.months);
    if (!PURCHASE_TERMS.includes(months)) throw bad(`Plazo válido: ${PURCHASE_TERMS.join(' o ')} meses`);
    if (c.purchase_months) throw bad('La opción de compra ya fue ejercida', 409);
    const st = statement(db, c.id);
    if (st.rentRemaining > 0) throw bad(`Faltan ${st.rentRemaining} de canon por pagar`, 409);
    const principal = c.price - Math.round(c.price * c.discount_pct);
    const rows = purchaseSchedule(principal, c.purchase_ea, months), start = today();
    db.exec('BEGIN');
    try {
      const ins = db.prepare("INSERT INTO ledger (contract_id,type,entry_date,amount,concept,category) VALUES (?,'cargo',?,?,?,'compra')");
      for (const x of rows) { const d = new Date(start + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + x.n); ins.run(c.id, d.toISOString().slice(0, 10), x.amount, `Cuota compra ${x.n} de ${months}`); }
      db.prepare("UPDATE contracts SET purchase_months=?, purchase_exercised_at=datetime('now'), status='opcion_compra' WHERE id=?").run(months, c.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(req, 'opcion_compra', 'contract', c.id, `${months} meses`);
    res.status(201).json({ months, principal, monthlyPayment: rows[0].amount, installments: rows.length });
  }));

  r.put('/vehicles/:id', allow(), wrap((req, res) => {
    const b = req.body || {}, id = Number(req.params.id), cur = db.prepare('SELECT * FROM vehicles WHERE id=?').get(id);
    if (!cur) throw bad('No encontrado', 404);
    const price = b.price ?? cur.price, weekly = b.weekly_rent ?? cur.weekly_rent, weeks = b.rent_weeks ?? cur.rent_weeks,
      disc = b.discount_pct ?? cur.discount_pct, ea = b.purchase_ea ?? cur.purchase_ea, stock = b.stock ?? cur.stock;
    if (!(price > 0) || !(weekly > 0) || !Number.isInteger(weeks) || weeks < 1 || !(disc >= 0 && disc < 1) || !(ea >= 0 && ea <= 1) || !Number.isInteger(stock) || stock < 0) throw bad('Valores inválidos');
    db.prepare('UPDATE vehicles SET price=?,weekly_rent=?,rent_weeks=?,discount_pct=?,purchase_ea=?,stock=?,active=? WHERE id=?').run(price, weekly, weeks, disc, ea, stock, (b.active ?? cur.active) ? 1 : 0, id);
    audit(req, 'editar_vehiculo', 'vehicle', id, JSON.stringify(b));
    res.json({ ok: true });
  }));

  // Habeas data: supresión a solicitud del titular (no aplica con contrato) y retención automática.
  r.post('/applications/:id/erase', allow(), wrap((req, res) => {
    if (String(req.body?.reason || '').trim().length < 5) throw bad('Indica el motivo de la supresión');
    if (!eraseApplication(db, removeFile, Number(req.params.id), { keepRow: true })) throw bad('La solicitud tiene contrato: no se puede suprimir', 409);
    audit(req, 'suprimir_datos', 'application', req.params.id, req.body.reason); res.json({ ok: true });
  }));
  r.post('/retention/run', allow(), wrap((req, res) => { const o = runRetention(db, cfg, removeFile); audit(req, 'retencion', null, null, JSON.stringify(o)); res.json(o); }));
  return r;
}
