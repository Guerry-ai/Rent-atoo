import { Router } from 'express';
import { bad, wrap, sha256, newToken, safeEq } from '../lib.js';
import { createCharges, today } from '../finance.js';

const APP_STATUS = ['en_revision', 'aprobada', 'rechazada'];
const CHECK_STATUS = ['pendiente', 'sin_hallazgos', 'con_hallazgos', 'error'];
export const OFFICIAL = {
  antecedentes_judiciales: 'https://antecedentes.policia.gov.co:7005/WebJudicial/',
  procuraduria: 'https://www.procuraduria.gov.co/Pages/Generacion-de-antecedentes.aspx',
  contraloria: 'https://www.contraloria.gov.co/',
  simit: 'https://www.fcm.org.co/simit/',
};

export function adminRoutes({ db, cfg, fileUrl, provider }) {
  const r = Router();
  r.use((req, res, next) => {
    if (!cfg.adminToken) return res.status(503).json({ error: 'ADMIN_TOKEN no configurado' });
    if (!safeEq(req.get('x-admin-token') || '', cfg.adminToken)) return res.status(401).json({ error: 'No autorizado' });
    next();
  });
  const audit = (req) => req.get('x-admin-name')?.slice(0, 60) || 'staff';

  r.get('/applications', wrap((req, res) => res.json(db.prepare(
    `SELECT a.id,a.status,a.full_name,a.doc_number,a.phone,a.weeks,a.weekly_payment,a.down_payment,a.created_at,a.submitted_at,v.model vehicle,
      (SELECT COUNT(*) FROM checks c WHERE c.application_id=a.id AND c.status='pendiente') pending_checks,
      (SELECT COUNT(*) FROM checks c WHERE c.application_id=a.id AND c.status='con_hallazgos') flagged
     FROM applications a JOIN vehicles v ON v.id=a.vehicle_id WHERE a.status<>'borrador' ORDER BY a.id DESC`).all())));

  r.get('/applications/:id', wrap((req, res) => {
    const a = db.prepare('SELECT a.*, v.model vehicle FROM applications a JOIN vehicles v ON v.id=a.vehicle_id WHERE a.id=?').get(Number(req.params.id));
    if (!a) throw bad('No encontrada', 404);
    const files = db.prepare("SELECT id,kind,mime,meta,sha256,created_at FROM files WHERE owner_type='application' AND owner_id=?").all(a.id)
      .map((f) => ({ ...f, meta: JSON.parse(f.meta), url: fileUrl(f.id) }));
    const { token_hash, ...rest } = a;
    res.json({ ...rest, data: JSON.parse(a.data), files,
      consents: db.prepare('SELECT consent_id,text_version,text_sha256,signature_name,ip,accepted_at FROM consents WHERE application_id=?').all(a.id),
      checks: db.prepare('SELECT * FROM checks WHERE application_id=? ORDER BY id').all(a.id).map((c) => ({ ...c, officialUrl: OFFICIAL[c.type] || null })),
      contract: db.prepare('SELECT id,unit_id,start_date,status FROM contracts WHERE application_id=?').get(a.id) || null });
  }));

  // Ejecuta proveedores integrados; sin proveedor configurado la verificación queda pendiente para revisión manual.
  r.post('/applications/:id/checks/run', wrap(async (req, res) => {
    const a = db.prepare('SELECT * FROM applications WHERE id=?').get(Number(req.params.id));
    if (!a || a.status === 'borrador') throw bad('No encontrada', 404);
    const out = [];
    for (const c of db.prepare("SELECT * FROM checks WHERE application_id=? AND category='externa' AND status='pendiente'").all(a.id)) {
      const p = await provider(c.type, { docType: JSON.parse(a.data).personal.docType, docNumber: a.doc_number, fullName: a.full_name });
      if (p) { db.prepare("UPDATE checks SET status=?,notes=?,report_ref=?,checked_by='proveedor',checked_at=datetime('now') WHERE id=?").run(p.status, p.notes ?? null, p.reportRef ?? null, c.id); out.push({ type: c.type, status: p.status }); }
      else out.push({ type: c.type, status: 'pendiente', note: 'Sin proveedor configurado: verificación manual' });
    }
    res.json(out);
  }));

  r.patch('/checks/:id', wrap((req, res) => {
    const { status, notes, reportRef } = req.body || {};
    if (!CHECK_STATUS.includes(status)) throw bad('Estado inválido');
    if (status === 'con_hallazgos' && !String(notes || '').trim()) throw bad('Describe los hallazgos');
    const x = db.prepare("UPDATE checks SET status=?,notes=?,report_ref=?,checked_by=?,checked_at=datetime('now') WHERE id=?")
      .run(status, String(notes ?? '').slice(0, 2000) || null, String(reportRef ?? '').slice(0, 100) || null, audit(req), Number(req.params.id));
    if (!x.changes) throw bad('No encontrada', 404);
    res.json({ ok: true });
  }));

  r.patch('/applications/:id', wrap((req, res) => {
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
    res.json({ ok: true });
  }));

  // Unidades físicas
  r.get('/units', wrap((req, res) => res.json(db.prepare('SELECT u.*, v.model FROM units u JOIN vehicles v ON v.id=u.vehicle_id ORDER BY u.id').all())));
  r.post('/units', wrap((req, res) => {
    const b = req.body || {}, vin = String(b.vin || '').toUpperCase(), plate = String(b.plate || '').toUpperCase();
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw bad('VIN inválido (17 caracteres)');
    if (!/^[A-Z]{3}\d{2}[A-Z\d]$/.test(plate)) throw bad('Placa inválida');
    if (!db.prepare('SELECT 1 FROM vehicles WHERE id=?').get(Number(b.vehicleId))) throw bad('Modelo no encontrado', 404);
    try {
      const id = db.prepare('INSERT INTO units (vehicle_id,vin,plate,color,year,odometer) VALUES (?,?,?,?,?,?)')
        .run(Number(b.vehicleId), vin, plate, b.color ?? null, Number(b.year) || null, Number(b.odometer) || 0).lastInsertRowid;
      res.status(201).json({ id: Number(id) });
    } catch (e) { if (/UNIQUE/.test(e.message)) throw bad('VIN o placa ya registrados', 409); throw e; }
  }));

  // Contrato: convierte solicitud aprobada en contrato y genera el estado de cuenta (cargos semanales).
  r.post('/applications/:id/contract', wrap((req, res) => {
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
      const cid = Number(db.prepare(`INSERT INTO contracts (application_id,unit_id,token_hash,price,down_payment,weeks,weekly_payment,annual_rate,start_date)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(a.id, u.id, sha256(token), a.price, a.down_payment, a.weeks, a.weekly_payment, a.annual_rate, start).lastInsertRowid);
      createCharges(db, cid, start, a.weeks, a.weekly_payment);
      db.prepare("UPDATE units SET status='asignada' WHERE id=?").run(u.id);
      db.prepare('UPDATE vehicles SET stock=MAX(stock-1,0) WHERE id=?').run(a.vehicle_id);
      db.prepare("UPDATE applications SET status='contrato' WHERE id=?").run(a.id);
      db.exec('COMMIT');
      const portal = `${cid}.${token}`;
      res.status(201).json({ contractId: cid, portalToken: portal, portalUrl: `${cfg.baseUrl}/portal.html?t=${portal}` });
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }));

  r.get('/contracts', wrap((req, res) => res.json(db.prepare(
    `SELECT c.id,c.start_date,c.status,c.weekly_payment,a.full_name,a.phone,u.plate,u.id unit_id FROM contracts c
     JOIN applications a ON a.id=c.application_id JOIN units u ON u.id=c.unit_id ORDER BY c.id DESC`).all())));

  r.put('/vehicles/:id', wrap((req, res) => {
    const b = req.body || {}, id = Number(req.params.id), cur = db.prepare('SELECT * FROM vehicles WHERE id=?').get(id);
    if (!cur) throw bad('No encontrado', 404);
    const price = b.price ?? cur.price, rate = b.annual_rate ?? cur.annual_rate, stock = b.stock ?? cur.stock, pct = b.min_down_pct ?? cur.min_down_pct;
    if (!(price > 0) || !(rate >= 0 && rate <= 1) || !Number.isInteger(stock) || stock < 0 || !(pct >= 0.1 && pct < 1)) throw bad('Valores inválidos');
    db.prepare('UPDATE vehicles SET price=?,annual_rate=?,stock=?,min_down_pct=?,active=? WHERE id=?').run(price, rate, stock, pct, (b.active ?? cur.active) ? 1 : 0, id);
    res.json({ ok: true });
  }));
  return r;
}
