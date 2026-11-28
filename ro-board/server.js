import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COOKIE_MAX_AGE, COOKIE_NAME, clientIdentity, createAuth, loginFailureLine, readCookie } from './lib/auth.js';
import { resolveConfig } from './lib/config.js';
import { bucketCounts, filterOptions, FLAG_LABELS, parseGrid, presentRos } from './lib/parse.js';
import { sampleGrid } from './lib/sample.js';
import { fetchSheetGrid } from './lib/sheets.js';
import { isSnapshotStale } from './public/view.js';

const root = path.dirname(fileURLToPath(import.meta.url));
loadLocalEnv(path.join(root, '.env'));
const publicDir = path.join(root, 'public');
const CACHE_MS = 5 * 60 * 1000;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const PUBLIC_FILES = new Set([
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/view.js',
  '/manifest.webmanifest',
  '/sw.js',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
]);

const activeConfig = resolveConfig(process.env);
const demo = activeConfig.demo;
const openGate = activeConfig.open;
const auth = activeConfig.passcode && activeConfig.secret
  ? createAuth({
    secret: activeConfig.secret,
    passcode: activeConfig.passcode,
    failDelayMs: failDelayMs(),
  })
  : null;

let cache = null;

export function createServer() {
  return http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error(`request failed: ${error.code || 'error'}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'error' });
    });
  });
}

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/healthz') {
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/login') {
    return login(req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/logout') {
    res.setHeader('Set-Cookie', sessionCookie('', true));
    return sendJson(res, 200, { ok: true });
  }
  if (url.pathname === '/api/board') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method' });
    if (!authed(req)) return sendJson(res, 401, { error: 'unauthorized' });
    return board(req, res, url);
  }
  if (url.pathname.startsWith('/api/')) {
    if (!authed(req)) return sendJson(res, 401, { error: 'unauthorized' });
    return sendJson(res, 404, { error: 'not_found' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'method' });
  }
  if (!PUBLIC_FILES.has(url.pathname)) {
    res.writeHead(302, {
      location: '/',
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
    });
    res.end();
    return;
  }
  return sendFile(req, res, url.pathname);
}

async function login(req, res) {
  if (!auth) return sendJson(res, 503, { error: 'not_configured' });
  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    const status = error.code === 'too_large' ? 413 : 400;
    return sendJson(res, status, { error: 'bad_request' });
  }
  if (!body || typeof body.passcode !== 'string') {
    return sendJson(res, 400, { error: 'bad_request' });
  }
  const identity = clientKey(req);
  const result = await auth.checkPasscode(body.passcode, identity.address);
  if (!result.ok && !result.misconfigured) {
    if (identity.cookieToSet) res.setHeader('Set-Cookie', loginCookie(identity.cookieToSet));
    console.log(loginFailureLine(identity, result, activeConfig.secret));
  }
  if (result.misconfigured) return sendJson(res, 503, { error: 'not_configured' });
  if (result.limited) {
    res.setHeader('Retry-After', String(result.retryAfter || 60));
    return sendJson(res, 429, { error: 'rate_limited' });
  }
  if (!result.ok) return sendJson(res, 401, { error: 'unauthorized' });
  res.setHeader('Set-Cookie', sessionCookie(result.token, false));
  return sendJson(res, 200, { ok: true });
}

async function board(req, res, url) {
  const refresh = url.searchParams.get('refresh') === '1';
  try {
    const payload = await loadBoard(refresh);
    return sendJson(res, 200, payload);
  } catch (error) {
    const code = error.code || 'sheets_failed';
    console.error(`board load failed: ${code}`);
    const status = code === 'not_configured' || code === 'sheet_id_invalid' || code === 'service_account_invalid'
      ? 503
      : 502;
    return sendJson(res, status, { error: code === 'not_configured' ? 'not_configured' : 'unavailable' });
  }
}

export async function loadBoard(refresh) {
  if (!refresh && cache && Date.now() - cache.at < CACHE_MS) {
    return boardResponse(cache.payload, true);
  }
  try {
    const grid = await loadGrid();
    const parsed = parseGrid(grid);
    const showGross = /^(1|true|yes)$/i.test(String(process.env.SHOW_GROSS || '').trim());
    const ros = presentRos(parsed.ros, showGross);
    const now = Date.now();
    const payload = {
      lastUpdated: parsed.lastUpdated,
      buckets: bucketCounts(parsed.ros),
      filters: filterOptions(parsed.ros),
      flagLabels: FLAG_LABELS,
      warnings: parsed.warnings,
      gate: !openGate,
      showGross,
      ros,
      fetchedAt: new Date(now).toISOString(),
    };
    cache = { at: now, payload };
    return boardResponse(payload, false);
  } catch (error) {
    if (!cache) throw error;
    console.error(`board load failed: ${error.code || 'error'}`);
    const updated = cache.payload.lastUpdated || 'an unknown time';
    return boardResponse(cache.payload, true, `Could not refresh the sheet. Showing the copy as of ${updated}.`);
  }
}

function boardResponse(payload, fromCache, loadWarning = '') {
  return { ...payload, stale: isSnapshotStale(payload.lastUpdated), fromCache, loadWarning };
}

async function loadGrid() {
  if (demo) return sampleGrid(activeConfig.snapshotAt);
  const sheetId = process.env.SHEET_ID || '';
  const serviceAccountJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '';
  if (!sheetId || !serviceAccountJson) {
    throw coded('not_configured');
  }
  return fetchSheetGrid({
    serviceAccountJson,
    sheetId,
    tab: process.env.SHEET_TAB || 'RO Board',
  });
}

function authed(req) {
  if (openGate) return true;
  if (!auth) return false;
  return auth.verifySession(readCookie(req.headers.cookie, COOKIE_NAME));
}

function clientKey(req) {
  return clientIdentity(req.headers, req.socket?.remoteAddress || '', { secret: activeConfig.secret });
}

function loginCookie(token) {
  return [
    `ro_login=${token}`,
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=900',
  ].join('; ');
}

function failDelayMs() {
  const raw = String(process.env.LOGIN_FAIL_DELAY_MS ?? '').trim();
  if (!raw) return 300;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : 300;
}

function sessionCookie(token, clear) {
  const attributes = [
    `${COOKIE_NAME}=${clear ? '' : token}`,
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${clear ? 0 : COOKIE_MAX_AGE}`,
  ];
  if (clear) attributes.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  return attributes.join('; ');
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'x-robots-tag': 'noindex, nofollow',
  });
  res.end(payload);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2048) throw coded('too_large');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw coded('bad_json');
  }
}

function shellVersion() {
  const raw = process.env.RENDER_GIT_COMMIT || process.env.RO_BOARD_BUILD || 'dev';
  const clean = String(raw).replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 64);
  return clean || 'dev';
}

function sendFile(req, res, pathname) {
  if (pathname === '/sw.js') {
    sendServiceWorker(req, res);
    return;
  }
  const filePath = safePublicPath(pathname);
  if (!filePath) {
    sendText(res, 404, 'Not found');
    return;
  }
  fs.stat(filePath, (error, stat) => {
    if (error || !stat.isFile()) {
      sendText(res, 404, 'Not found');
      return;
    }
    const type = TYPES[path.extname(filePath)] || 'application/octet-stream';
    res.writeHead(req.method === 'HEAD' ? 200 : 200, {
      'content-type': type,
      'content-length': stat.size,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self'; manifest-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'",
      'x-robots-tag': 'noindex, nofollow',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  });
}

function sendServiceWorker(req, res) {
  const file = path.join(publicDir, 'sw.js');
  fs.readFile(file, 'utf8', (error, source) => {
    if (error) {
      sendText(res, 404, 'Not found');
      return;
    }
    const body = `self.RO_BOARD_BUILD=${JSON.stringify(shellVersion())};\n${source}`;
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-cache',
      'service-worker-allowed': '/',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
}

function safePublicPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (!relative || relative.includes('\0')) return null;
  const full = path.resolve(publicDir, relative);
  if (full !== publicDir && !full.startsWith(publicDir + path.sep)) return null;
  return full;
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(text);
}

function coded(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function loadLocalEnv(file) {
  if (process.env.NODE_ENV === 'production') return;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const match of text.matchAll(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/gm)) {
    if (process.env[match[1]]) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (!activeConfig.ok) {
    console.error(`ro-board refused to start. Missing ${activeConfig.missing.join(', ')}.`);
    process.exit(1);
  }
  const port = Number(process.env.PORT) || 3000;
  const host = [0, 0, 0, 0].join('.');
  const server = createServer();
  server.listen(port, host, () => {
    const mode = openGate ? 'demo-open' : (demo ? 'demo' : 'live');
    console.log(`ro-board listening on ${port} (${mode})`);
  });
}
