// Operación en producción: jobs persistidos con bloqueo (un solo líder), métricas Prometheus, health, respaldos y validación de configuración.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const INSTANCE = `${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

// ---- Métricas (contadores en memoria, formato Prometheus) ----
export function makeMetrics() {
  const c = new Map(), started = Date.now();
  const inc = (name, labels = {}, n = 1) => { const k = name + JSON.stringify(labels); const e = c.get(k) || { name, labels, v: 0 }; e.v += n; c.set(k, e); };
  const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const render = (extra = []) => {
    const lines = ['# TYPE rentatoo_uptime_seconds gauge', `rentatoo_uptime_seconds ${Math.round((Date.now() - started) / 1000)}`];
    for (const e of c.values()) lines.push(`${e.name}${Object.keys(e.labels).length ? `{${Object.entries(e.labels).map(([k, v]) => `${k}="${esc(v)}"`).join(',')}}` : ''} ${e.v}`);
    for (const [n, v, l] of extra) lines.push(`${n}${l ? `{${Object.entries(l).map(([k, x]) => `${k}="${esc(x)}"`).join(',')}}` : ''} ${v}`);
    return lines.join('\n') + '\n';
  };
  return { inc, render };
}

// ---- Jobs: ejecución con bloqueo en BD para que solo una instancia corra cada tarea ----
export function runJob(db, name, fn, { lockSec = 600 } = {}) {
  db.prepare('INSERT OR IGNORE INTO jobs (name) VALUES (?)').run(name);
  const got = db.prepare("UPDATE jobs SET locked_by=?, locked_until=datetime('now', ?) WHERE name=? AND (locked_until IS NULL OR locked_until < datetime('now') OR locked_by=?)")
    .run(INSTANCE, `+${lockSec} seconds`, name, INSTANCE);
  if (!got.changes) return Promise.resolve({ skipped: true, reason: 'otra instancia ejecuta el job' });
  return Promise.resolve().then(fn).then((out) => {
    db.prepare("UPDATE jobs SET last_run_at=datetime('now'), last_status='ok', last_detail=?, runs=runs+1, locked_until=NULL WHERE name=?").run(JSON.stringify(out ?? null).slice(0, 500), name);
    return { ok: true, out };
  }, (e) => {
    db.prepare("UPDATE jobs SET last_run_at=datetime('now'), last_status='error', last_detail=?, runs=runs+1, errors=errors+1, locked_until=NULL WHERE name=?").run(String(e.message).slice(0, 500), name);
    return { ok: false, error: e.message };
  });
}

// Registra jobs periódicos (intervalo en ms). `firstDelay` evita ráfaga al arrancar.
export function schedule(db, specs, log = console) {
  const timers = specs.map(({ name, every, fn, firstDelay = 30e3 }) => {
    const tick = async () => { const r = await runJob(db, name, fn); if (r.ok === false) log.error(`job ${name}:`, r.error); else if (!r.skipped) log.log(`job ${name}:`, JSON.stringify(r.out)); };
    const t1 = setTimeout(tick, firstDelay), t2 = setInterval(tick, every); t1.unref(); t2.unref();
    return [t1, t2];
  });
  return () => timers.flat().forEach((t) => { clearTimeout(t); clearInterval(t); });
}

// ---- Respaldo SQLite consistente (VACUUM INTO) con retención ----
export function backupDb(db, dir, { keep = 14, now = new Date() } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const name = `rent-${now.toISOString().replace(/[:.]/g, '-')}.db`, file = path.join(dir, name);
  if (fs.existsSync(file)) fs.rmSync(file);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const all = fs.readdirSync(dir).filter((f) => /^rent-.*\.db$/.test(f)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) fs.rmSync(path.join(dir, old));
  return { file: name, bytes: fs.statSync(file).size, kept: Math.min(all.length, keep) };
}

// ---- Validación de configuración al arrancar ----
export function validateConfig(cfg, env = process.env) {
  const errors = [], warnings = [], prod = env.NODE_ENV === 'production';
  if (prod && !cfg.fileKey) errors.push('FILE_ENC_KEY es obligatorio en producción');
  if (prod && !env.URL_SECRET) errors.push('URL_SECRET es obligatorio en producción (las URL firmadas deben sobrevivir reinicios)');
  if (prod && !/^https:\/\//.test(cfg.baseUrl)) errors.push('BASE_URL debe ser https:// en producción');
  if (prod && cfg.wompi.enabled && !cfg.wompi.eventsSecret) errors.push('WOMPI_EVENTS_SECRET es obligatorio con Wompi activo (firma de webhooks)');
  if (prod && cfg.wompi.enabled && !cfg.wompi.privateKey) warnings.push('WOMPI_PRIVATE_KEY no definido: el recaudo automático y la consulta directa no funcionarán');
  if (prod && cfg.payments.simulate) errors.push('PAYMENTS_SIMULATE no debe estar activo en producción');
  if (prod && cfg.docusign.simulate) errors.push('DOCUSIGN_SIMULATE no debe estar activo en producción');
  if (prod && !env.METRICS_TOKEN) warnings.push('METRICS_TOKEN no definido: /metrics responderá 404');
  if (!cfg.whatsapp?.token) warnings.push('WhatsApp sin configurar: los mensajes quedan en cola (envío manual)');
  return { errors, warnings };
}

export function opsRoutes(app, { db, cfg, metrics, version = '1.0.0' }) {
  app.use((req, res, next) => {
    const id = req.get('x-request-id')?.slice(0, 64) || crypto.randomBytes(8).toString('hex'), t0 = process.hrtime.bigint();
    req.id = id; res.set('X-Request-Id', id);
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6, route = req.route?.path ? (req.baseUrl || '') + req.route.path : req.path.startsWith('/api') ? '/api/*' : 'static';
      metrics.inc('rentatoo_http_requests_total', { method: req.method, status: String(res.statusCode)[0] + 'xx' });
      if (process.env.LOG_REQUESTS === '1' || res.statusCode >= 500) console.log(JSON.stringify({ t: new Date().toISOString(), id, m: req.method, p: route, s: res.statusCode, ms: Math.round(ms) }));
    });
    next();
  });
  app.get('/healthz', (req, res) => res.json({ ok: true, version, uptime: Math.round(process.uptime()) }));
  app.get('/readyz', (req, res) => {
    try { db.prepare('SELECT 1').get(); res.json({ ok: true, db: 'ok' }); } catch { res.status(503).json({ ok: false, db: 'error' }); }
  });
  app.get('/metrics', (req, res) => {
    const tok = process.env.METRICS_TOKEN;
    if (process.env.NODE_ENV === 'production' && !tok) return res.status(404).end();
    if (tok && req.get('authorization') !== `Bearer ${tok}`) return res.status(401).end();
    const q = (sql) => db.prepare(sql).get().n, extra = [
      ['rentatoo_contracts_active', q("SELECT COUNT(*) n FROM contracts WHERE status IN ('activo','en_mora')")],
      ['rentatoo_payments_pending', q("SELECT COUNT(*) n FROM payments WHERE status='pendiente'")],
      ['rentatoo_notifications_queued', q("SELECT COUNT(*) n FROM notifications WHERE status='cola'")],
      ['rentatoo_alerts_open', q("SELECT COUNT(*) n FROM alerts WHERE status='abierta'")],
      ['rentatoo_applications_to_review', q("SELECT COUNT(*) n FROM applications WHERE status IN ('enviada','en_revision')")],
    ];
    for (const j of db.prepare('SELECT name,errors,runs FROM jobs').all()) { extra.push(['rentatoo_job_runs_total', j.runs, { job: j.name }]); extra.push(['rentatoo_job_errors_total', j.errors, { job: j.name }]); }
    res.type('text/plain; version=0.0.4').send(metrics.render(extra));
  });
}
