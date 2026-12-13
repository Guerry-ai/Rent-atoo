import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { rentPlan, purchaseOffer } from './calc.js';
import crypto from 'node:crypto';
import { bad, wrap, makeUploader, sign, safeEq, parseKey, sendDecrypted } from './lib.js';
import { authRoutes, userRoutes, authMiddleware } from './routes/auth.js';
import { applicantRoutes } from './routes/applicants.js';
import { adminRoutes } from './routes/admin.js';
import { fleetRoutes } from './routes/fleet.js';
import { portalRoutes, webhookRoute } from './routes/portal.js';
import { makeProvider } from './providers.js';
import { runRetention } from './retention.js';
import { makeDocusign } from './docusign.js';
import { partsRoutes } from './routes/parts.js';
import { kbRoutes } from './routes/kb.js';
import { syncAccounting } from './accounting.js';
import { accountingRoutes } from './routes/accounting.js';
import { reconciliationRoutes } from './routes/reconciliation.js';
import { managementRoutes } from './routes/management.js';
import { predictiveRoutes } from './routes/predictive.js';
import { oemRoutes } from './routes/oem.js';
import { publicApi, integrationAdminRoutes } from './routes/integrations.js';
import { makeWompiClient, makeChecksProvider, makeMarketplace } from './integrations.js';
import { makeLlm } from './llm.js';
import { makeMetrics, opsRoutes, backupDb, validateConfig } from './ops.js';
import { makeWhatsapp, makeEmail, makePush, generate as genNotif, dispatch as dispatchNotif } from './notify.js';
import { makeBiometric } from './decision.js';
import { runAutopay } from './autopay.js';
import { scoreAll, sohAlerts } from './risk.js';
import { signalLossCheck } from './security.js';
import { awardPoints } from './services.js';
import { closeLots } from './auction.js';
import { growthAdminRoutes, growthPortalRoutes, growthPublicRoutes } from './routes/growth.js';
import { docusignWebhook } from './signing.js';
import { buildContractPdf } from './contract-pdf.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const vehicleOut = (v) => v && { ...v, features: JSON.parse(v.features || '[]'), active: !!v.active };

export function loadConfig(o = {}) {
  const e = process.env;
  const wompi = { publicKey: e.WOMPI_PUBLIC_KEY, integritySecret: e.WOMPI_INTEGRITY_SECRET, eventsSecret: e.WOMPI_EVENTS_SECRET,
    checkoutUrl: e.WOMPI_CHECKOUT_URL || 'https://checkout.wompi.co/p/', apiUrl: e.WOMPI_API_URL || 'https://production.wompi.co/v1', privateKey: e.WOMPI_PRIVATE_KEY, ...o.wompi };
  wompi.enabled = !!(wompi.publicKey && wompi.integritySecret);
  return { uploadDir: e.UPLOAD_DIR || 'data/uploads', fileKey: parseKey(e.FILE_ENC_KEY), urlSecret: e.URL_SECRET || crypto.randomBytes(32).toString('hex'),
    retention: { draftDays: Number(e.RETENTION_DRAFT_DAYS) || 30, rejectedDays: Number(e.RETENTION_REJECTED_DAYS) || 180 }, currency: 'COP', minAge: 21,
    baseUrl: e.BASE_URL || `http://localhost:${e.PORT || 3000}`,
    company: { name: e.COMPANY_NAME || '[RAZÓN SOCIAL]', nit: e.COMPANY_NIT || '[NIT]', email: e.COMPANY_EMAIL || '[CORREO HABEAS DATA]',
      repName: e.COMPANY_REP_NAME, address: e.COMPANY_ADDRESS, signerEmail: e.COMPANY_SIGNER_EMAIL },
    payments: { simulate: e.PAYMENTS_SIMULATE === '1' },
    whatsapp: { token: e.WHATSAPP_TOKEN, phoneId: e.WHATSAPP_PHONE_ID, apiUrl: e.WHATSAPP_API_URL || 'https://graph.facebook.com/v20.0', ...o.whatsapp },
    email: { url: e.EMAIL_API_URL, apiKey: e.EMAIL_API_KEY, from: e.EMAIL_FROM, ...o.email },
    push: { enabled: e.PUSH_ENABLED === '1', apiUrl: e.PUSH_API_URL || 'https://exp.host/--/api/v2/push/send', ...o.push },
    decision: { autoApprove: e.AUTO_APPROVE === '1', ...o.decision },
    economics: { unitCostRatio: Number(e.UNIT_COST_RATIO) || 0.85, maintReservePerKm: Number(e.MAINT_RESERVE_PER_KM) || 0, residual: {}, ...o.economics },
    security: { zoneKm: Number(e.SECURITY_ZONE_KM) || 80, ...o.security },
    backupDir: e.BACKUP_DIR || 'data/backups', backupKeep: Number(e.BACKUP_KEEP) || 14,
    checks: { url: e.CHECKS_API_URL, apiKey: e.CHECKS_API_KEY, ...o.checks },
    marketplace: { url: e.MARKETPLACE_API_URL, apiKey: e.MARKETPLACE_API_KEY, ...o.marketplace },
    accounting: { vatRate: Number(e.ACCOUNTING_VAT_RATE) || 0, ...o.accounting },
    llm: { apiKey: e.LLM_API_KEY, model: e.LLM_MODEL || 'claude-sonnet-5-5', baseUrl: e.LLM_BASE_URL, ...o.llm }, ...o, wompi,
    docusign: { integrationKey: e.DOCUSIGN_INTEGRATION_KEY, userId: e.DOCUSIGN_USER_ID, accountId: e.DOCUSIGN_ACCOUNT_ID, hmacKey: e.DOCUSIGN_CONNECT_HMAC_KEY,
      privateKey: e.DOCUSIGN_PRIVATE_KEY ? e.DOCUSIGN_PRIVATE_KEY.replace(/\\n/g, '\n') : undefined,
      authHost: e.DOCUSIGN_AUTH_HOST || 'account-d.docusign.com', authScheme: 'https', baseUrl: e.DOCUSIGN_BASE_URL || 'https://demo.docusign.net/restapi',
      simulate: e.DOCUSIGN_SIMULATE === '1', ...o.docusign } };
}

export function createApp(db, opts = {}) {
  const cfg = loadConfig(opts);
  if (!cfg.fileKey && process.env.NODE_ENV === 'production') throw new Error('FILE_ENC_KEY es obligatorio en producción (cifrado de archivos en reposo)');
  if (!cfg.fileKey) console.warn('ADVERTENCIA: FILE_ENC_KEY no definido; los archivos se guardan SIN cifrar.');
  const app = express();
  const metrics = makeMetrics();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
    next();
  });
  opsRoutes(app, { db, cfg, metrics });
  app.use('/api/webhooks/docusign', express.raw({ type: () => true, limit: '2mb' }));
  app.use('/api/v1', express.json({ limit: '1mb' })); // lotes de telemetría
  app.use(express.json({ limit: '100kb' }));
  app.use(express.static(path.join(__dir, '../../public')));

  const uploader = makeUploader(cfg.uploadDir, cfg.fileKey);
  const urlSecret = cfg.urlSecret;
  const fileUrl = (id) => { const exp = Math.floor(Date.now() / 1000) + 900; return `/api/files/${id}?exp=${exp}&sig=${sign(urlSecret, id, exp)}`; };
  const saveFile = ({ ownerType, ownerId, kind, stored, meta = {} }) => Number(db.prepare(
    'INSERT INTO files (owner_type,owner_id,kind,path,mime,size,sha256,meta,enc) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(ownerType, ownerId, kind, stored.rel, stored.mime, stored.size, stored.sha, JSON.stringify(meta), stored.enc ? 1 : 0).lastInsertRowid);
  const removeFile = (id) => {
    const f = db.prepare('SELECT path FROM files WHERE id=?').get(id);
    if (!f) return;
    db.prepare('DELETE FROM files WHERE id=?').run(id);
    fs.rmSync(path.join(cfg.uploadDir, f.path), { force: true });
  };
  app.locals.runAccounting = () => syncAccounting(db, { vatRate: cfg.accounting.vatRate });
  app.locals.runRetention = () => runRetention(db, cfg, removeFile);
  const ds = makeDocusign(cfg.docusign);
  const checksProvider = makeChecksProvider(cfg, db);
  const ctx = { db, cfg, ds, llm: makeLlm(cfg.llm), uploader, fileUrl, saveFile, removeFile, provider: checksProvider || makeProvider(opts.providers), wompi: makeWompiClient(cfg, db), marketplace: makeMarketplace(cfg, db) };

  // Archivos privados: URL firmada de 15 min (el panel/portal la obtiene ya autenticado). Soporta Range para video.
  app.get('/api/files/:id', wrap((req, res) => {
    const id = Number(req.params.id), exp = Number(req.query.exp);
    if (!(exp > Date.now() / 1000) || !safeEq(String(req.query.sig || ''), sign(urlSecret, id, exp))) throw bad('Enlace vencido o inválido', 403);
    const f = db.prepare('SELECT path,mime,enc FROM files WHERE id=?').get(id);
    if (!f) throw bad('No encontrado', 404);
    res.set({ 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=600', 'Content-Disposition': 'inline' });
    const abs = path.resolve(cfg.uploadDir, f.path);
    if (!f.enc) return res.sendFile(abs);
    if (!cfg.fileKey) throw bad('Falta FILE_ENC_KEY para leer archivos cifrados', 500);
    sendDecrypted(res, abs, cfg.fileKey);
  }));

  app.get('/api/config', (req, res) => res.json({ currency: cfg.currency, minAge: cfg.minAge, signing: ds.available }));
  app.get('/api/vehicles', wrap((req, res) => res.json(db.prepare('SELECT * FROM vehicles WHERE active=1 ORDER BY price').all().map(vehicleOut))));
  app.get('/api/vehicles/:id', wrap((req, res) => {
    const v = db.prepare('SELECT * FROM vehicles WHERE (slug=? OR id=?) AND active=1').get(req.params.id, Number(req.params.id) || 0);
    if (!v) throw bad('Vehículo no encontrado', 404);
    res.json(vehicleOut(v));
  }));
  app.get('/api/quote', wrap((req, res) => {
    const v = db.prepare('SELECT * FROM vehicles WHERE (slug=? OR id=?) AND active=1').get(String(req.query.vehicle), Number(req.query.vehicle) || 0);
    if (!v) throw bad('Vehículo no encontrado', 404);
    res.json({ vehicle: v.slug, rent: rentPlan({ weeklyRent: v.weekly_rent, weeks: v.rent_weeks }),
      purchase: purchaseOffer({ commercialValue: v.price, discountPct: v.discount_pct, ea: v.purchase_ea }) });
  }));

  const sendPdf = (res, buf, name) => { res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'no-store' }); res.send(buf); };
  app.get('/api/contract-model/:vehicle', wrap(async (req, res) => {
    const v = db.prepare('SELECT * FROM vehicles WHERE (slug=? OR id=?) AND active=1').get(req.params.vehicle, Number(req.params.vehicle) || 0);
    if (!v) throw bad('Vehículo no encontrado', 404);
    sendPdf(res, await buildContractPdf({ company: cfg.company, model: true, vehicle: v,
      terms: { price: v.price, weeklyRent: v.weekly_rent, weeks: v.rent_weeks, discountPct: v.discount_pct, ea: v.purchase_ea } }), `modelo-contrato-${v.slug}.pdf`);
  }));
  ctx.sendPdf = sendPdf;
  ctx.whatsapp = makeWhatsapp(cfg, db); ctx.push = makePush(cfg, db); ctx.email = makeEmail(cfg, db); ctx.biometric = makeBiometric(cfg, db, fileUrl); ctx.metrics = metrics;
  // Jobs periódicos (los ejecuta server.js con bloqueo; también se pueden lanzar a mano desde el panel)
  ctx.jobs = {
    contabilidad: () => app.locals.runAccounting(), retencion: () => app.locals.runRetention(),
    autopago: () => runAutopay(ctx), notificaciones: async () => ({ generadas: genNotif(db), envio: await dispatchNotif(ctx) }),
    riesgo: () => ({ ...scoreAll(db, new Date().toISOString().slice(0, 10)) }), antirrobo: () => ({ sinSenal: signalLossCheck(db), sohBajo: sohAlerts(db) }),
    puntos: () => ({ otorgados: awardPoints(db) }), subastas: () => ({ cerradas: closeLots(db) }), respaldo: () => backupDb(db, cfg.backupDir, { keep: cfg.backupKeep }),
  };
  app.locals.jobs = ctx.jobs; app.locals.cfg = cfg;
  app.use('/api', applicantRoutes(ctx));
  app.use('/api/webhooks/docusign', docusignWebhook(ctx));
  app.use('/api/webhooks', webhookRoute(ctx));
  app.use('/api/v1', growthPublicRoutes(ctx));
  app.use('/api/v1', publicApi(ctx));
  app.use('/api/portal', portalRoutes(ctx));
  app.use('/api/auth', authRoutes(ctx));
  app.use('/api/admin', authMiddleware(db));
  app.use('/api/admin', adminRoutes(ctx));
  app.use('/api/admin', fleetRoutes(ctx));
  app.use('/api/admin', partsRoutes(ctx));
  app.use('/api/admin', kbRoutes(ctx));
  app.use('/api/admin', accountingRoutes(ctx));
  app.use('/api/admin', reconciliationRoutes(ctx));
  app.use('/api/admin', managementRoutes(ctx));
  app.use('/api/admin', integrationAdminRoutes(ctx));
  app.use('/api/admin', predictiveRoutes(ctx));
  app.use('/api/admin', oemRoutes(ctx));
  app.use('/api/admin', growthAdminRoutes(ctx));
  app.use('/api/admin', userRoutes(ctx));

  app.use('/api', (req, res) => res.status(404).json({ error: 'No encontrado' }));
  app.use((err, req, res, next) => {
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Archivo demasiado grande' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
    if (err.name === 'MulterError') return res.status(400).json({ error: 'Carga inválida' });
    console.error(err); res.status(500).json({ error: 'Error interno' });
  });
  return app;
}
