import crypto from 'node:crypto';

export const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** Quote a tab name for an A1 range. Read-only; this module never writes. */
export function sheetRange(tab) {
  const name = String(tab || 'RO Board').replace(/'/g, "''");
  return `'${name}'!A:ZZ`;
}

export function normalizeSheetId(input) {
  const value = String(input || '').trim();
  const fromUrl = value.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return fromUrl ? fromUrl[1] : value;
}

export async function fetchSheetGrid({ serviceAccountJson, sheetId, tab }) {
  const account = parseServiceAccount(serviceAccountJson);
  const id = normalizeSheetId(sheetId);
  if (!/^[a-zA-Z0-9_-]{10,}$/.test(id)) {
    throw coded('sheet_id_invalid');
  }
  const token = await fetchAccessToken(account);
  const range = sheetRange(tab);
  const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}`);
  url.searchParams.set('valueRenderOption', 'UNFORMATTED_VALUE');
  const response = await request(url, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    await response.text().catch(() => '');
    throw coded('sheets_failed');
  }
  const payload = await response.json();
  return Array.isArray(payload.values) ? payload.values : [];
}

function parseServiceAccount(raw) {
  let account;
  try {
    account = JSON.parse(String(raw || ''));
  } catch {
    throw coded('service_account_invalid');
  }
  if (!account || typeof account.client_email !== 'string' || typeof account.private_key !== 'string') {
    throw coded('service_account_invalid');
  }
  if (!account.private_key.includes('\n') && account.private_key.includes('\\n')) {
    account.private_key = account.private_key.replace(/\\n/g, '\n');
  }
  return account;
}

async function fetchAccessToken(account) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64url(JSON.stringify({
    iss: account.client_email,
    scope: SHEETS_SCOPE,
    aud: account.token_uri || TOKEN_URL,
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  let signature;
  try {
    signature = signer.sign(account.private_key).toString('base64url');
  } catch {
    throw coded('service_account_invalid');
  }
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: `${unsigned}.${signature}`,
  });
  const response = await request(account.token_uri || TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!response.ok) {
    await response.text().catch(() => '');
    throw coded('token_failed');
  }
  const payload = await response.json();
  if (!payload.access_token) throw coded('token_failed');
  return payload.access_token;
}

async function request(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch {
    throw coded('sheets_failed');
  } finally {
    clearTimeout(timer);
  }
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

function coded(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}
