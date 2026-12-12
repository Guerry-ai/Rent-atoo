import { openDb } from './db.js';
import { createApp, loadConfig } from './app.js';
import { createUser } from './routes/auth.js';

const port = process.env.PORT || 3000, db = openDb();
if (!db.prepare('SELECT COUNT(*) c FROM users').get().c) {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (email && password) { createUser(db, { email, name: 'Administrador', role: 'admin', password }); console.log(`Administrador inicial creado: ${email}`); }
  else console.warn('No hay usuarios: define ADMIN_EMAIL y ADMIN_PASSWORD (≥12 caracteres, letras y números) para crear el primer administrador.');
}
const app = createApp(db);
app.listen(port, () => console.log(`Rent-atoo en http://localhost:${port}`));
setInterval(() => { try { console.log('Contabilidad:', app.locals.runAccounting()); } catch (e) { console.error(e); } }, 6 * 3600e3).unref();
setInterval(() => { try { console.log('Retención:', app.locals.runRetention()); } catch (e) { console.error(e); } }, 24 * 3600e3).unref();
