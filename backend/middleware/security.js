import crypto from 'node:crypto';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';

// Ephemeral fallback secret for local development only
const DEV_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret() {
  const secret = process.env.SESSION_SECRET;
  if (secret && !secret.startsWith('replace_with_') && secret.length >= 16) {
    return secret;
  }
  return DEV_FALLBACK_SECRET;
}

// 1. Helmet CSP & Security Headers (OWASP Web 2025 & LLM10:2026)
export const securityHeaders = helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:'],
    },
  },
});

// 2. Strict CORS Allowlist
export const corsMiddleware = cors({
  origin: (origin, cb) => {
    const allowed = (process.env.ALLOWED_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!origin || allowed.includes(origin)) return cb(null, true);
    return cb(new Error('CORS_BLOCKED'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-student-token'],
});

// 3. Rate Limiters (OWASP LLM06:2026 Unbounded Consumption)
const isTestEnv = process.env.NODE_ENV === 'test';

export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: isTestEnv ? 1000 : 120,
  standardHeaders: true,
  legacyHeaders: false,
});

export const aiCoachLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: isTestEnv ? 100 : 6, // Max 6 AI calls/min per IP/client
  message: { error: 'เรียกโค้ช AI ถี่เกินไป กรุณารอสักครู่แล้วลองใหม่' },
});

export const adminPinLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTestEnv ? 100 : 5, // Brute-force lockout after 5 wrong PIN attempts
  message: { error: 'กรอกรหัส Admin ผิดเกินกำหนด กรุณารอ 15 นาที' },
});

// 4. Input Sanitizer (OWASP LLM01:2026 — Strip zero-width, bidi override & Unicode tag chars)
export function sanitizeStudentText(raw, maxLen = 1500) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/[\u{E0000}-\u{E007F}]/gu, '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen);
}

// 5. Timing-safe scrypt Admin PIN Hashing & Verification
export function hashAdminPin(pinInput) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pinInput), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyAdminPin(pinInput) {
  const stored = process.env.ADMIN_PIN_HASH || '';
  if (!stored || stored.startsWith('replace_with_')) {
    // Dev convenience only when ADMIN_PIN_HASH is unconfigured in non-production
    if (process.env.NODE_ENV !== 'production' && process.env.DEV_ADMIN_PIN) {
      const a = Buffer.from(String(pinInput || ''));
      const b = Buffer.from(String(process.env.DEV_ADMIN_PIN));
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    return false;
  }
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(String(pinInput ?? ''), salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

// 6. Signed HttpOnly Session Tokens (HMAC-SHA256)
export function signSessionToken(payload, ttlSec = 60 * 60 * 8) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8'));
    if (parsed.exp && parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function cookieOptions(maxAgeMs = 8 * 60 * 60 * 1000) {
  const isProd = process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
    maxAge: maxAgeMs,
    path: '/',
  };
}

export function requireAdmin(req, res, next) {
  const cookieToken = req.cookies?.cer_admin_session;
  const authHeader = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : null;
  const verified = verifySessionToken(cookieToken || authHeader);
  if (!verified || verified.role !== 'admin') {
    return res.status(401).json({ error: 'ต้องเข้าสู่ระบบครูผู้สอน (Admin PIN) ก่อน' });
  }
  req.admin = verified;
  return next();
}

export function extractStudentAuth(req) {
  const cookieToken = req.cookies?.cer_student_session;
  const headerToken = req.headers['x-student-token'];
  const verified = verifySessionToken(cookieToken || headerToken);
  if (!verified || verified.role !== 'student') return null;
  return verified;
}

export function requireStudent(req, res, next) {
  const student = extractStudentAuth(req);
  if (!student) {
    return res.status(401).json({ error: 'กรุณาเลือกห้องและเลขที่นักเรียนก่อนเริ่มทำกิจกรรม' });
  }
  req.student = student;
  return next();
}
