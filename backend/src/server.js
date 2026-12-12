import { openDb } from './db.js';
import { createApp } from './app.js';
import { createUser } from './routes/auth.js';
import { schedule } from './ops.js';
import { validateConfig } from './ops.js';

const port = process.env.PORT || 3000, db = openDb();
if (!db.prepare('SELECT COUNT(*) c FROM users').get().c) {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (email && password) { createUser(db, { email, name: 'Administrador', role: 'admin', password }); console.log(`Administrador inicial creado: ${email}`); }
  else console.warn('No hay usuarios: define ADMIN_EMAIL y ADMIN_PASSWORD (≥12 caracteres, letras y números) para crear el primer administrador.');
}
const app = createApp(db), cfg = app.locals.cfg, v = validateConfig(cfg);
for (const w of v.warnings) console.warn('Config:', w);
if (v.errors.length) { for (const e of v.errors) console.error('Config inválida:', e); process.exit(1); }
const server = app.listen(port, () => console.log(`Rent-atoo en http://localhost:${port}`));
const H = 3600e3, J = app.locals.jobs;
const stop = schedule(db, [
  { name: 'contabilidad', every: 6 * H, fn: J.contabilidad }, { name: 'retencion', every: 24 * H, fn: J.retencion },
  { name: 'autopago', every: 6 * H, fn: J.autopago }, { name: 'notificaciones', every: 15 * 60e3, fn: J.notificaciones },
  { name: 'riesgo', every: 24 * H, fn: J.riesgo }, { name: 'antirrobo', every: 1 * H, fn: J.antirrobo },
  { name: 'puntos', every: 6 * H, fn: J.puntos }, { name: 'subastas', every: 15 * 60e3, fn: J.subastas }, { name: 'respaldo', every: 24 * H, fn: J.respaldo, firstDelay: 120e3 },
]);
// Cierre ordenado: deja de aceptar conexiones, termina las en curso y cierra la base
const shutdown = (sig) => { console.log(`${sig}: cerrando…`); stop(); server.close(() => { try { db.close(); } catch {} process.exit(0); }); setTimeout(() => process.exit(1), 15e3).unref(); };
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => shutdown(s));
