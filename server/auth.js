// Tiny signed-cookie sessions (no session store needed).
import crypto from 'node:crypto';

const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) {
  console.warn('[auth] SESSION_SECRET not set — using a random one (everyone is logged out on restart).');
}

export const TEACHER_COOKIE = 'adab_t';
export const STUDENT_COOKIE = 'adab_s';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function hmac(payload) {
  return crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}

export function sign(obj, maxAgeSec) {
  const body = Buffer.from(JSON.stringify({ ...obj, exp: Date.now() + maxAgeSec * 1000 })).toString('base64url');
  return `${body}.${hmac(body)}`;
}

export function verify(token) {
  if (!token || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = hmac(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function setCookie(req, res, name, value, maxAgeSec) {
  const secure = req.secure ? '; Secure' : '';
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`);
}

export function clearCookie(req, res, name) {
  setCookie(req, res, name, '', 0);
}

export function getTeacher(req) {
  const data = verify(parseCookies(req)[TEACHER_COOKIE]);
  return data && data.role === 'teacher' ? data : null;
}

export function getStudentToken(req) {
  const data = verify(parseCookies(req)[STUDENT_COOKIE]);
  return data && data.sid ? data : null;
}

export function requireTeacher(req, _res, next) {
  if (!getTeacher(req)) return next(new HttpError(401, 'Teacher login required.'));
  next();
}

/** Compare a submitted password with ADMIN_PASSWORD in constant time. */
export function checkAdminPassword(submitted) {
  const real = adminPassword();
  if (!real) return false;
  const a = crypto.createHash('sha256').update(String(submitted || '')).digest();
  const b = crypto.createHash('sha256').update(real).digest();
  return crypto.timingSafeEqual(a, b);
}

export function adminPassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  // Local development convenience only: no DATABASE_URL means we're running on a laptop.
  if (!process.env.DATABASE_URL) return 'teacher';
  return null;
}

// Very small in-memory limiter for failed teacher logins (per IP).
const failures = new Map();
export function loginLimiter(req) {
  const key = req.ip;
  const now = Date.now();
  const entry = failures.get(key);
  if (entry && entry.until > now && entry.count >= 10) {
    throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
  }
  return {
    fail() {
      const e = failures.get(key);
      if (!e || e.until < now) failures.set(key, { count: 1, until: now + 10 * 60 * 1000 });
      else e.count += 1;
    },
    ok() {
      failures.delete(key);
    },
  };
}
