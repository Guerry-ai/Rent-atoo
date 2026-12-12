import { Router } from 'express';
import multer from 'multer';
import { bad, wrap } from '../lib.js';
import { allow, auditor } from './auth.js';
import { decodeVin, fitmentForVin, upsertOem, importOemCsv } from '../oem.js';

const mem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5e6, files: 1 } }).single('file');

// Catálogo de números OEM por vehículo y consulta por VIN.
export function oemRoutes({ db }) {
  const r = Router(), audit = auditor(db), READ = allow('servicio', 'analista', 'gerente'), WRITE = allow('servicio', 'analista');
  r.get('/oem', READ, wrap((req, res) => {
    const veh = Number(req.query.vehicle) || null, w = ['p.active=1'], a = [];
    if (veh) { w.push('pv.vehicle_id=?'); a.push(veh); }
    const rows = db.prepare(`SELECT p.id partId, p.sku, p.name, p.system, pv.vehicle_id vehicleId, v.model, o.id oemId, o.oem, o.brand, o.alternates, o.year_from yearFrom, o.year_to yearTo, o.verified, o.source
      FROM parts p JOIN part_vehicles pv ON pv.part_id=p.id JOIN vehicles v ON v.id=pv.vehicle_id LEFT JOIN part_oem o ON o.part_id=p.id AND o.vehicle_id=pv.vehicle_id WHERE ${w.join(' AND ')} ORDER BY v.id, p.system, p.name`).all(...a)
      .map((x) => ({ ...x, alternates: x.alternates ? JSON.parse(x.alternates) : [], verified: !!x.verified }));
    res.json(req.query.missing === '1' ? rows.filter((x) => !x.oem) : rows);
  }));
  r.put('/parts/:id/oem', WRITE, wrap((req, res) => {
    const b = req.body || {}, out = upsertOem(db, { partId: Number(req.params.id), vehicleId: Number(b.vehicleId), oem: b.oem, brand: b.brand ? String(b.brand).slice(0, 60) : null,
      alternates: Array.isArray(b.alternates) ? b.alternates : [], yearFrom: b.yearFrom ?? null, yearTo: b.yearTo ?? null, verified: !!b.verified, source: 'manual' });
    audit(req, 'oem_guardar', 'part', req.params.id, `${b.oem} veh ${b.vehicleId}`); res.status(out.created ? 201 : 200).json(out);
  }));
  r.delete('/oem/:id', WRITE, wrap((req, res) => {
    const x = db.prepare('DELETE FROM part_oem WHERE id=?').run(Number(req.params.id)); if (!x.changes) throw bad('No encontrado', 404);
    audit(req, 'oem_eliminar', 'part_oem', req.params.id); res.json({ ok: true });
  }));
  r.post('/oem/import', WRITE, mem, wrap((req, res) => {
    const text = req.file ? req.file.buffer.toString('utf8') : String(req.body?.csv || '');
    if (!text.trim()) throw bad('Adjunta el CSV de números OEM');
    const out = importOemCsv(db, text); audit(req, 'oem_importar', 'part_oem', null, JSON.stringify({ created: out.created, updated: out.updated, errors: out.errors.length })); res.json(out);
  }));
  // Decodifica el VIN y devuelve los repuestos del vehículo con su número OEM.
  r.get('/vin/:vin', READ, wrap((req, res) => {
    const dec = decodeVin(req.params.vin); if (!dec.valid) throw bad(dec.reason, 400);
    const f = fitmentForVin(db, dec.vin); if (!f.unit) throw bad('VIN no registrado en la flota', 404); res.json(f);
  }));
  return r;
}
