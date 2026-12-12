import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { quote, schedule } from './calc.js';
import { bad, wrap, makeUploader, sign, safeEq } from './lib.js';
import { applicantRoutes } from './routes/applicants.js';
import { adminRoutes } from './routes/admin.js';
import { fleetRoutes } from './routes/fleet.js';
import { portalRoutes, webhookRoute } from './routes/portal.js';
import { makeProvider } from './providers.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const vehicleOut = (v) => v && { ...v, features: JSON.parse(v.features || '[]'), active: !!v.active };

export function loadConfig(o = {}) {
  const e = process.env;
  const wompi = { publicKey: e.WOMPI_PUBLIC_KEY, integritySecret: e.WOMPI_INTEGRITY_SECRET, eventsSecret: e.WOMPI_EVENTS_SECRET,
    checkoutUrl: e.WOMPI_CHECKOUT_URL || 'https://checkout.wompi.co/p/', ...o.wompi };
  wompi.enabled = !!(wompi.publicKey && wompi.integritySecret);
  return { adminToken: e.ADMIN_TOKEN, uploadDir: e.UPLOAD_DIR || 'data/uploads', currency: 'COP', minAge: 21,
    baseUrl: e.BASE_URL || `http://localhost:${e.PORT || 3000}`,
    company: { name: e.COMPANY_NAME || '[RAZÓN SOCIAL]', nit: e.COMPANY_NIT || '[NIT]', email: e.COMPANY_EMAIL || '[CORREO HABEAS DATA]' },
    payments: { simulate: e.PAYMENTS_SIMULATE === '1' }, ...o, wompi };
}

export function createApp(db, opts = {}) {
  const cfg = loadConfig(opts);
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use(express.static(path.join(__dir, '../../public')));

  const uploader = makeUploader(cfg.uploadDir);
  const urlSecret = `files:${cfg.adminToken || 'dev'}:${cfg.uploadDir}`;
  const fileUrl = (id) => { const exp = Math.floor(Date.now() / 1000) + 900; return `/api/files/${id}?exp=${exp}&sig=${sign(urlSecret, id, exp)}`; };
  const saveFile = ({ ownerType, ownerId, kind, stored, meta = {} }) => Number(db.prepare(
    'INSERT INTO files (owner_type,owner_id,kind,path,mime,size,sha256,meta) VALUES (?,?,?,?,?,?,?,?)')
    .run(ownerType, ownerId, kind, stored.rel, stored.mime, stored.size, stored.sha, JSON.stringify(meta)).lastInsertRowid);
  const removeFile = (id) => {
    const f = db.prepare('SELECT path FROM files WHERE id=?').get(id);
    if (!f) return;
    db.prepare('DELETE FROM files WHERE id=?').run(id);
    fs.rmSync(path.join(cfg.uploadDir, f.path), { force: true });
  };
  const ctx = { db, cfg, uploader, fileUrl, saveFile, removeFile, provider: makeProvider(opts.providers) };

  // Archivos privados: URL firmada de 15 min (el panel/portal la obtiene ya autenticado). Soporta Range para video.
  app.get('/api/files/:id', wrap((req, res) => {
    const id = Number(req.params.id), exp = Number(req.query.exp);
    if (!(exp > Date.now() / 1000) || !safeEq(String(req.query.sig || ''), sign(urlSecret, id, exp))) throw bad('Enlace vencido o inválido', 403);
    const f = db.prepare('SELECT path,mime FROM files WHERE id=?').get(id);
    if (!f) throw bad('No encontrado', 404);
    res.set({ 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=600', 'Content-Disposition': 'inline' });
    res.sendFile(path.resolve(cfg.uploadDir, f.path));
  }));

  app.get('/api/config', (req, res) => res.json({ currency: cfg.currency, minAge: cfg.minAge }));
  app.get('/api/vehicles', wrap((req, res) => res.json(db.prepare('SELECT * FROM vehicles WHERE active=1 ORDER BY price').all().map(vehicleOut))));
  app.get('/api/vehicles/:id', wrap((req, res) => {
    const v = db.prepare('SELECT * FROM vehicles WHERE (slug=? OR id=?) AND active=1').get(req.params.id, Number(req.params.id) || 0);
    if (!v) throw bad('Vehículo no encontrado', 404);
    res.json(vehicleOut(v));
  }));
  app.get('/api/quote', wrap((req, res) => {
    const v = db.prepare('SELECT * FROM vehicles WHERE (slug=? OR id=?) AND active=1').get(String(req.query.vehicle), Number(req.query.vehicle) || 0);
    if (!v) throw bad('Vehículo no encontrado', 404);
    const weeks = Number(req.query.weeks ?? 104), down = Number(req.query.down ?? v.price * v.min_down_pct);
    if (down < v.price * v.min_down_pct) throw bad(`Enganche mínimo ${(v.min_down_pct * 100).toFixed(0)}% (${Math.ceil(v.price * v.min_down_pct)})`);
    const q = quote({ price: v.price, downPayment: down, weeks, annualRate: v.annual_rate });
    res.json({ vehicle: v.slug, ...q, weeklyPayment: Math.ceil(q.weeklyPayment), schedule: schedule(q, Math.max(1, Math.floor(weeks / 12))) });
  }));

  app.use('/api', applicantRoutes(ctx));
  app.use('/api/webhooks', webhookRoute(ctx));
  app.use('/api/portal', portalRoutes(ctx));
  app.use('/api/admin', adminRoutes(ctx));
  app.use('/api/admin', fleetRoutes(ctx));

  app.use('/api', (req, res) => res.status(404).json({ error: 'No encontrado' }));
  app.use((err, req, res, next) => {
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Archivo demasiado grande' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
    if (err.name === 'MulterError') return res.status(400).json({ error: 'Carga inválida' });
    console.error(err); res.status(500).json({ error: 'Error interno' });
  });
  return app;
}
