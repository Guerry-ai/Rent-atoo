import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { pipeline } from 'node:stream/promises';

export const bad = (m, status = 400) => Object.assign(new Error(m), { status });
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const newToken = () => crypto.randomBytes(24).toString('hex');
export const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export const wrap = (fn) => (req, res, next) =>
  Promise.resolve().then(() => fn(req, res, next)).catch((e) => {
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error(e); res.status(500).json({ error: 'Error interno' });
  });

// Detección de tipo por firma binaria (no confiamos en el mime del cliente).
export function sniff(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (b.subarray(0, 4).toString() === '%PDF') return 'application/pdf';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  if (b.subarray(4, 8).toString() === 'ftyp') {
    const brand = b.subarray(8, 12).toString();
    if (['heic', 'heix', 'heim', 'mif1'].includes(brand)) return 'image/heic';
    return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  }
  return null;
}
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf',
  'video/webm': 'webm', 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
const LIMIT = { image: 25e6, pdf: 15e6, video: 200e6 };

export function makeUploader(dir, key = null) {
  fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
  const mu = multer({ dest: path.join(dir, 'tmp'), limits: { fileSize: LIMIT.video, files: 1 } });
  return {
    single: mu.single('file'),
    async storeBuffer(buf, allow) {
      const p = path.join(dir, 'tmp', newToken());
      fs.writeFileSync(p, buf);
      return this.store({ path: p, size: buf.length }, allow);
    },
    discard(f) { if (f) fs.rmSync(f.path, { force: true }); },
    // allow: subconjunto de ['image','pdf','video']
    async store(file, allow) {
      if (!file) throw bad('Falta el archivo');
      try {
        const fd = fs.openSync(file.path, 'r'); const head = Buffer.alloc(16);
        fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
        const mime = sniff(head);
        const cls = !mime ? null : mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'pdf';
        if (!cls || !allow.includes(cls)) throw bad('Tipo de archivo no permitido');
        if (file.size > LIMIT[cls]) throw bad('Archivo demasiado grande');
        const hash = crypto.createHash('sha256');
        await new Promise((ok, ko) => fs.createReadStream(file.path).on('data', (d) => hash.update(d)).on('end', ok).on('error', ko));
        const rel = path.join(String(new Date().getFullYear()), `${newToken()}.${EXT[mime]}`);
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        if (key) await encryptFile(file.path, path.join(dir, rel), key);
        else fs.renameSync(file.path, path.join(dir, rel));
        return { rel, mime, size: file.size, sha: hash.digest('hex'), enc: key ? 1 : 0 };
      } finally { fs.rmSync(file.path, { force: true }); }
    },
  };
}

export const sign = (secret, id, exp) => crypto.createHmac('sha256', secret).update(`${id}.${exp}`).digest('hex');

export function limiter(max, windowMs) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now(), k = req.ip, arr = (hits.get(k) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) return res.status(429).json({ error: 'Demasiados intentos, intenta más tarde' });
    arr.push(now); hits.set(k, arr); next();
  };
}

// ---- Contraseñas (scrypt) ----
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
const DUMMY = hashPassword('dummy-password-for-timing');
export function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored || DUMMY).split(':');
  const h = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 64);
  return stored ? crypto.timingSafeEqual(h, Buffer.from(hash, 'hex')) : false;
}

// ---- Cifrado de archivos en reposo: AES-256-GCM. Formato: "RA1" | iv(12) | ciphertext | tag(16) ----
export function parseKey(hex) {
  if (!hex) return null;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('FILE_ENC_KEY debe ser 64 caracteres hexadecimales (32 bytes)');
  return Buffer.from(hex, 'hex');
}
export async function encryptFile(src, dst, key) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const out = fs.createWriteStream(dst);
  out.write(Buffer.concat([Buffer.from('RA1'), iv]));
  await pipeline(fs.createReadStream(src), c, out, { end: false });
  await new Promise((ok, ko) => out.end(c.getAuthTag(), (e) => (e ? ko(e) : ok())));
}
export function sendDecrypted(res, file, key) {
  const st = fs.statSync(file), fd = fs.openSync(file, 'r'), head = Buffer.alloc(15), tag = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 15, 0); fs.readSync(fd, tag, 0, 16, st.size - 16); fs.closeSync(fd);
  if (head.subarray(0, 3).toString() !== 'RA1') throw bad('Archivo corrupto', 500);
  const d = crypto.createDecipheriv('aes-256-gcm', key, head.subarray(3, 15)); d.setAuthTag(tag);
  res.set('Content-Length', String(st.size - 31));
  pipeline(fs.createReadStream(file, { start: 15, end: st.size - 17 }), d, res).catch(() => res.destroy());
}
