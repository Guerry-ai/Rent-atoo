import { Router } from 'express';
import { bad, wrap, sha256, newToken, hashPassword, verifyPassword, limiter } from '../lib.js';

export const ROLES = ['admin', 'analista', 'servicio', 'inspector', 'contador', 'gerente'];
const SESSION_HOURS = 12, MAX_FAILS = 5, LOCK_MIN = 15;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 12 || pw.length > 200 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw))
    throw bad('La contraseña debe tener mínimo 12 caracteres, con letras y números');
}

export function createUser(db, { email, name, role, password, centerId = null }) {
  email = String(email || '').trim().toLowerCase();
  if (!EMAIL.test(email) || !String(name || '').trim() || !ROLES.includes(role)) throw bad('Datos de usuario inválidos');
  checkPassword(password);
  if (centerId != null && !db.prepare('SELECT 1 FROM service_centers WHERE id=?').get(Number(centerId))) throw bad('Centro de servicio no encontrado', 404);
  try { return Number(db.prepare('INSERT INTO users (email,name,role,pass_hash,center_id) VALUES (?,?,?,?,?)').run(email, name.trim().slice(0, 80), role, hashPassword(password), centerId).lastInsertRowid); }
  catch (e) { if (/UNIQUE/.test(e.message)) throw bad('El correo ya está registrado', 409); throw e; }
}

export const auditor = (db) => (req, action, entity = null, entityId = null, detail = null) =>
  db.prepare('INSERT INTO audit (user_id,user_email,action,entity,entity_id,detail,ip) VALUES (?,?,?,?,?,?,?)')
    .run(req.user?.id ?? null, req.user?.email ?? null, action, entity, entityId == null ? null : String(entityId), detail ? String(detail).slice(0, 500) : null, req.ip);

export const authMiddleware = (db) => wrap((req, res, next) => {
  const h = req.get('authorization') || '', tok = h.startsWith('Bearer ') ? h.slice(7) : '';
  const u = tok && db.prepare(`SELECT u.id,u.email,u.name,u.role,u.center_id FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires_at>datetime('now') AND u.active=1`).get(sha256(tok));
  if (!u) throw bad('Sesión inválida o vencida', 401);
  req.user = u; next();
});

// admin siempre pasa; el resto solo con los roles indicados.
export const allow = (...roles) => (req, res, next) =>
  req.user.role === 'admin' || roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Sin permiso para esta acción' });

export function authRoutes({ db }) {
  const r = Router(), audit = auditor(db);
  r.post('/login', limiter(20, 15 * 60e3), wrap((req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase(), pw = String(req.body?.password || '');
    const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    const locked = u && db.prepare("SELECT ? > datetime('now') l").get(u.locked_until || '0').l;
    const ok = verifyPassword(pw, u?.pass_hash);
    if (locked) throw bad('Cuenta bloqueada temporalmente por intentos fallidos', 423);
    if (!u || !u.active || !ok) {
      if (u) {
        const f = u.failed_logins + 1;
        db.prepare(f >= MAX_FAILS ? `UPDATE users SET failed_logins=0, locked_until=datetime('now','+${LOCK_MIN} minutes') WHERE id=?` : 'UPDATE users SET failed_logins=? WHERE id=?')
          .run(...(f >= MAX_FAILS ? [u.id] : [f, u.id]));
        audit({ user: u, ip: req.ip }, 'login_fallido', 'user', u.id);
      }
      throw bad('Credenciales inválidas', 401);
    }
    db.prepare('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=?').run(u.id);
    const token = newToken();
    db.prepare(`INSERT INTO sessions (user_id,token_hash,expires_at) VALUES (?,?,datetime('now','+${SESSION_HOURS} hours'))`).run(u.id, sha256(token));
    db.prepare("DELETE FROM sessions WHERE expires_at<datetime('now')").run();
    audit({ user: u, ip: req.ip }, 'login', 'user', u.id);
    res.json({ token, user: { id: u.id, email: u.email, name: u.name, role: u.role } });
  }));

  const staff = authMiddleware(db);
  r.get('/me', staff, (req, res) => res.json(req.user));
  r.post('/logout', staff, wrap((req, res) => {
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha256(req.get('authorization').slice(7)));
    res.json({ ok: true });
  }));
  r.post('/password', staff, wrap((req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (!verifyPassword(String(req.body?.current || ''), u.pass_hash)) throw bad('Contraseña actual incorrecta', 401);
    checkPassword(req.body?.next);
    db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPassword(req.body.next), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(u.id, sha256(req.get('authorization').slice(7)));
    audit(req, 'cambio_password', 'user', u.id); res.json({ ok: true });
  }));
  return r;
}

export function userRoutes({ db }) {
  const r = Router(), audit = auditor(db);
  r.use(allow()); // solo admin
  r.get('/users', wrap((req, res) => res.json(db.prepare('SELECT u.id,u.email,u.name,u.role,u.active,u.locked_until,u.created_at,u.center_id,c.name center FROM users u LEFT JOIN service_centers c ON c.id=u.center_id ORDER BY u.id').all())));
  r.post('/users', wrap((req, res) => { const id = createUser(db, { ...(req.body || {}), centerId: req.body?.centerId ?? null }); audit(req, 'crear_usuario', 'user', id, req.body.role); res.status(201).json({ id }); }));
  r.patch('/users/:id', wrap((req, res) => {
    const id = Number(req.params.id), b = req.body || {}, u = db.prepare('SELECT * FROM users WHERE id=?').get(id);
    if (!u) throw bad('No encontrado', 404);
    if (id === req.user.id && (b.active === false || (b.role && b.role !== u.role))) throw bad('No puedes desactivarte ni cambiar tu propio rol');
    if (b.role !== undefined && !ROLES.includes(b.role)) throw bad('Rol inválido');
    if (b.password !== undefined) checkPassword(b.password);
    if (b.centerId != null && !db.prepare('SELECT 1 FROM service_centers WHERE id=?').get(Number(b.centerId))) throw bad('Centro de servicio no encontrado', 404);
    db.prepare('UPDATE users SET role=?, active=?, pass_hash=?, center_id=?, failed_logins=0, locked_until=NULL WHERE id=?')
      .run(b.role ?? u.role, (b.active ?? !!u.active) ? 1 : 0, b.password ? hashPassword(b.password) : u.pass_hash, b.centerId === undefined ? u.center_id : b.centerId, id);
    if (b.active === false || b.password) db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    audit(req, 'editar_usuario', 'user', id, JSON.stringify({ role: b.role, active: b.active, password: !!b.password }));
    res.json({ ok: true });
  }));
  r.get('/audit', wrap((req, res) => res.json(db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(Math.min(Number(req.query.limit) || 200, 1000)))));
  return r;
}
