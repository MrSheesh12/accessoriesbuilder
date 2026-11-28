import crypto from 'node:crypto';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

const GLOBAL_KEY = '\0global';
const DEFAULT_FAIL_DELAY_MS = 300;

export function createAuth({
  secret,
  passcode,
  now = () => Date.now(),
  maxFails = 5,
  windowMs = 60 * 1000,
  globalMaxFails = 20,
  globalWindowMs = 15 * 60 * 1000,
  failDelayMs = DEFAULT_FAIL_DELAY_MS,
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!secret) {
    throw new Error('SESSION_SECRET is required');
  }
  const fails = new Map();
  const expectedPasscode = normalizePasscode(passcode);

  function signSession(exp = now() + THIRTY_DAYS_MS) {
    const body = Buffer.from(JSON.stringify({ v: 1, exp })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  function verifySession(token) {
    if (!token || typeof token !== 'string') return false;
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

  async function checkPasscode(input, key) {
    if (!expectedPasscode) return { ok: false, misconfigured: true };
    const clock = now();
    prune(clock);
    const global = fails.get(GLOBAL_KEY);
    if (overLimit(global, clock, globalMaxFails)) {
      await delay(failDelayMs);
      return { ok: false, limited: true, scope: 'global', retryAfter: retryAfter(global, clock) };
    }
    const entry = fails.get(key);
    if (overLimit(entry, clock, maxFails)) {
      await delay(failDelayMs);
      return { ok: false, limited: true, scope: 'client', retryAfter: retryAfter(entry, clock) };
    }
    if (safeEqual(normalizePasscode(input), expectedPasscode)) {
      fails.delete(key);
      return { ok: true, token: signSession() };
    }
    bump(key, clock, windowMs);
    bump(GLOBAL_KEY, clock, globalWindowMs);
    await delay(failDelayMs);
    return { ok: false, limited: false };
  }

  function bump(key, clock, window) {
    const entry = fails.get(key);
    const current = entry && entry.resetAt > clock ? entry : { count: 0, resetAt: clock + window };
    current.count += 1;
    fails.set(key, current);
  }

  function prune(clock) {
    if (fails.size < 500) return;
    for (const [key, entry] of fails) {
      if (entry.resetAt <= clock) fails.delete(key);
    }
  }

  return { signSession, verifySession, checkPasscode };
}

function overLimit(entry, clock, max) {
  return Boolean(entry && entry.resetAt > clock && entry.count >= max);
}

function retryAfter(entry, clock) {
  return Math.max(1, Math.ceil((entry.resetAt - clock) / 1000));
}

/** Trim surrounding whitespace only. Symbols and other characters stay in the UTF-8 bytes. */
export function normalizePasscode(value) {
  return String(value ?? '').trim();
}

function safeEqual(left, right) {
  const a = crypto.createHash('sha256').update(Buffer.from(left, 'utf8')).digest();
  const b = crypto.createHash('sha256').update(Buffer.from(right, 'utf8')).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Render's public edge is Cloudflare. CF-Connecting-IP is one client address
 * (Cloudflare rejects a client-supplied copy). Use its first address so a
 * later appended hop cannot move the bucket. True-Client-IP is the same kind
 * of header. X-Forwarded-For keeps a caller-chosen left side and a rotating
 * edge on the right, so the fallback is the hop just before that edge.
 * With no forwarded header, use the socket.
 */
export function clientIdentity(headers = {}, socketAddress = '') {
  const cloudflare = firstAddress(headerText(headers, 'cf-connecting-ip'));
  if (cloudflare) return { source: 'cf-connecting-ip', address: clip(cloudflare) };
  const truth = firstAddress(headerText(headers, 'true-client-ip'));
  if (truth) return { source: 'true-client-ip', address: clip(truth) };
  const forwarded = addresses(headerText(headers, 'x-forwarded-for'));
  if (forwarded.length >= 2) {
    return { source: 'x-forwarded-for', address: clip(forwarded[forwarded.length - 2]) };
  }
  if (forwarded.length === 1) {
    return { source: 'x-forwarded-for', address: clip(forwarded[0]) };
  }
  const socket = clip(socketAddress);
  return { source: 'socket', address: socket || 'unknown' };
}

export function clientAddress(headers = {}, socketAddress = '') {
  return clientIdentity(headers, socketAddress).address;
}

/** First two octets (or IPv6 groups) plus a short hash. Never the full address. */
export function maskAddress(address) {
  const value = String(address || '');
  const hash = crypto.createHash('sha256').update(value).digest('hex').slice(0, 8);
  const v4 = value.match(/^(\d{1,3})\.(\d{1,3})\./);
  if (v4) return `${v4[1]}.${v4[2]}…${hash}`;
  if (value.includes(':')) {
    const groups = value.split(':').filter((part) => part.length > 0);
    const prefix = groups.slice(0, 2).join(':') || 'v6';
    return `${prefix}…${hash}`;
  }
  return `ip…${hash}`;
}

function headerText(headers, name) {
  const value = headers[name] ?? headers[String(name).toLowerCase()];
  if (Array.isArray(value)) return value.map((part) => String(part)).join(',');
  if (value == null) return '';
  return String(value);
}

function addresses(value) {
  return String(value || '').split(',').map((part) => part.trim()).filter(Boolean);
}

function firstAddress(value) {
  return addresses(value)[0] || '';
}

function clip(value) {
  return String(value || '').trim().slice(0, 80);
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
