import crypto from 'node:crypto';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function createAuth({
  secret,
  passcode,
  now = () => Date.now(),
  maxFails = 8,
  windowMs = 15 * 60 * 1000,
} = {}) {
  if (!secret) {
    throw new Error('SESSION_SECRET is required');
  }
  const fails = new Map();
  const revoked = new Set();

  function fingerprint(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
  }

  function signSession(exp = now() + THIRTY_DAYS_MS) {
    const body = Buffer.from(JSON.stringify({ v: 1, exp })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  function revokeSession(token) {
    if (token) revoked.add(fingerprint(token));
  }

  function verifySession(token) {
    if (!token || typeof token !== 'string' || revoked.has(fingerprint(token))) return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [body, sig] = parts;
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    const left = Buffer.from(sig);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return false;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      return Boolean(payload && payload.v === 1 && typeof payload.exp === 'number' && payload.exp > now());
    } catch {
      return false;
    }
  }

  function checkPasscode(input, key) {
    if (!passcode) return { ok: false, misconfigured: true };
    const clock = now();
    prune(clock);
    const entry = fails.get(key);
    if (entry && entry.resetAt > clock && entry.count >= maxFails) {
      return { ok: false, limited: true, retryAfter: Math.ceil((entry.resetAt - clock) / 1000) };
    }
    if (safeEqual(String(input ?? ''), String(passcode))) {
      fails.delete(key);
      return { ok: true, token: signSession() };
    }
    const current = entry && entry.resetAt > clock ? entry : { count: 0, resetAt: clock + windowMs };
    current.count += 1;
    fails.set(key, current);
    if (current.count >= maxFails) {
      return { ok: false, limited: true, retryAfter: Math.ceil((current.resetAt - clock) / 1000) };
    }
    return { ok: false, limited: false };
  }

  function prune(clock) {
    if (fails.size < 500) return;
    for (const [key, entry] of fails) {
      if (entry.resetAt <= clock) fails.delete(key);
    }
  }

  return { signSession, verifySession, checkPasscode, revokeSession };
}

function safeEqual(left, right) {
  const a = crypto.createHash('sha256').update(left).digest();
  const b = crypto.createHash('sha256').update(right).digest();
  return crypto.timingSafeEqual(a, b);
}

export function readCookie(header, name) {
  if (!header) return '';
  for (const part of String(header).split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

export const COOKIE_NAME = 'ro_session';
export const COOKIE_MAX_AGE = 30 * 24 * 60 * 60;
