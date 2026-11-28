import crypto from 'node:crypto';
import { isIP } from 'node:net';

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
  const passcodeDigest = crypto.createHash('sha256').update(String(passcode ?? '')).digest();

  function sessionSignature(body) {
    return crypto.createHmac('sha256', secret)
      .update('ro_session\0')
      .update(passcodeDigest)
      .update(body)
      .digest('base64url');
  }

  function signSession(exp = now() + THIRTY_DAYS_MS) {
    const body = Buffer.from(JSON.stringify({ v: 1, exp })).toString('base64url');
    return `${body}.${sessionSignature(body)}`;
  }

  function verifySession(token) {
    if (!token || typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [body, sig] = parts;
    const left = Buffer.from(sig);
    const right = Buffer.from(sessionSignature(body));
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

const DIRECT_ADDRESS_HEADERS = ['cf-connecting-ip', 'true-client-ip', 'x-real-ip'];
const CLIENT_SOURCES = new Set([...DIRECT_ADDRESS_HEADERS, 'x-forwarded-for', 'socket', 'login-cookie']);

// Cloudflare's published edges plus the broader /12 that covers rotating
// WARP and iCloud Private Relay egress.
const CLOUDFLARE_V4 = [
  [[173, 245, 48, 0], 20],
  [[103, 21, 244, 0], 22],
  [[103, 22, 200, 0], 22],
  [[103, 31, 4, 0], 22],
  [[141, 101, 64, 0], 18],
  [[108, 162, 192, 0], 18],
  [[190, 93, 240, 0], 20],
  [[188, 114, 96, 0], 20],
  [[197, 234, 240, 0], 22],
  [[198, 41, 128, 0], 17],
  [[162, 158, 0, 0], 15],
  [[104, 16, 0, 0], 12],
  [[172, 64, 0, 0], 13],
  [[131, 0, 72, 0], 22],
];

/**
 * Prefer a public client address that is not a Cloudflare edge. On Render,
 * CF-Connecting-IP is often a rotating edge, and every X-Forwarded-For
 * hop beside the visitor can change with the proxy instance. When no stable
 * address is present, a signed login cookie is the bucket.
 */
export function clientIdentity(headers = {}, socketAddress = '', options = {}) {
  const ip = pickClientIp(headers, socketAddress);
  if (ip) return { ...ip, cookieToSet: '' };
  const secret = options.secret || '';
  const issued = secret ? readValidLoginId(secret, headers.cookie) : '';
  if (issued) return { source: 'login-cookie', address: issued, cookieToSet: '' };
  if (secret) {
    const minted = mintLoginId(secret);
    return { source: 'login-cookie', address: minted.id, cookieToSet: minted.token };
  }
  const socket = clip(socketAddress);
  return { source: 'socket', address: socket || 'unknown', cookieToSet: '' };
}

function pickClientIp(headers, socketAddress) {
  for (const source of DIRECT_ADDRESS_HEADERS) {
    const address = firstAddress(headerText(headers, source));
    if (isStableClient(address)) return { source, address: clip(address) };
  }
  const forwarded = addresses(headerText(headers, 'x-forwarded-for'));
  for (let index = forwarded.length - 1; index >= 0; index -= 1) {
    if (isStableClient(forwarded[index])) {
      return { source: 'x-forwarded-for', address: clip(forwarded[index]) };
    }
  }
  if (isStableClient(socketAddress)) return { source: 'socket', address: clip(socketAddress) };
  return null;
}

export function loginFailureLine(identity, result, secret) {
  const source = CLIENT_SOURCES.has(identity.source) ? identity.source : 'unknown';
  const key = crypto.createHmac('sha256', secret)
    .update('ro_login_log\0')
    .update(identity.address)
    .digest('hex')
    .slice(0, 16);
  const status = result.limited ? 429 : 401;
  return `ro-board login failed source=${source} key=${key} status=${status}`;
}

function mintLoginId(secret) {
  const id = crypto.randomBytes(16).toString('hex');
  return { id, token: `${id}.${loginMac(secret, id)}` };
}

function readValidLoginId(secret, cookieHeader) {
  const token = readCookie(cookieHeader, 'ro_login');
  const dot = token.indexOf('.');
  if (dot <= 0) return '';
  const id = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  if (!/^[0-9a-f]{32}$/.test(id)) return '';
  const expected = loginMac(secret, id);
  const left = Buffer.from(mac);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return '';
  return id;
}

function loginMac(secret, id) {
  return crypto.createHmac('sha256', secret).update(id).digest('base64url');
}

function isStableClient(value) {
  const address = String(value || '').trim();
  if (!address || isPrivate(address) || isCloudflare(address)) return false;
  return isIP(address) !== 0;
}

function isCloudflare(address) {
  const parts = ipv4Parts(address);
  if (!parts) return false;
  return CLOUDFLARE_V4.some(([base, bits]) => inCidr(parts, base, bits));
}

function isPrivate(address) {
  const parts = ipv4Parts(address);
  if (!parts) {
    const lower = String(address || '').toLowerCase();
    return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:');
  }
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function inCidr(parts, base, bits) {
  if (!parts || !base) return false;
  const address = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
  const network = ((base[0] << 24) | (base[1] << 16) | (base[2] << 8) | base[3]) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (address & mask) === (network & mask);
}

function ipv4Parts(value) {
  const match = String(value || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return null;
  return parts;
}

export function clientAddress(headers = {}, socketAddress = '') {
  return clientIdentity(headers, socketAddress).address;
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
