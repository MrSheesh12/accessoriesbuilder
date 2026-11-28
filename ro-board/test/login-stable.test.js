import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DEMO_MODE = '1';
process.env.APP_PASSCODE = 'p@ss!word';
process.env.SESSION_SECRET = 'test-secret-test-secret';
process.env.LOGIN_FAIL_DELAY_MS = '0';
process.env.SHEET_TAB = '';
delete process.env.SHEET_ID;
delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function login(base, passcode, headers = {}) {
  return fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ passcode }),
  });
}

test('six failures with rotating edges and one stable client address return 429', async (t) => {
  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.map((part) => String(part)).join(' '));
  const { createServer } = await import('../server.js?case=stable-ip');
  const server = createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  t.after(() => {
    console.log = original;
    return new Promise((resolve) => server.close(resolve));
  });

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await login(base, 'nope!', {
      'cf-connecting-ip': `104.28.${attempt}.20`,
      'true-client-ip': `104.28.${attempt}.21`,
      'x-real-ip': `10.${attempt}.1.1`,
      'x-forwarded-for': `198.51.100.${attempt}, 203.0.113.50, 10.${attempt}.0.8, 104.28.${attempt}.9`,
      'x-customer-phone': '5095550142',
    });
    assert.equal(response.status, attempt < 5 ? 401 : 429, String(attempt));
  }
  const rendered = logs.join('\n');
  const keys = [...rendered.matchAll(/key=203\.0…([0-9a-f]{8})/g)].map((match) => match[1]);
  assert.equal(keys.length, 6);
  assert.equal(new Set(keys).size, 1);
  assert.match(rendered, /source=x-forwarded-for/);
  assert.match(rendered, /names=.*cf-connecting-ip/);
  assert.match(rendered, /names=.*x-customer-phone/);
  assert.equal(rendered.includes('203.0.113.50'), false);
  assert.equal(rendered.includes('104.28.0.20'), false);
  assert.equal(rendered.includes('5095550142'), false);
  assert.equal(rendered.includes('nope!'), false);
});

test('a browser cookie stays the bucket when every address is a rotating edge', async (t) => {
  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.map((part) => String(part)).join(' '));
  const { createServer } = await import('../server.js?case=stable-cookie');
  const server = createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  t.after(() => {
    console.log = original;
    return new Promise((resolve) => server.close(resolve));
  });

  let cookie = '';
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const headers = {
      'cf-connecting-ip': `104.28.${attempt}.30`,
      'x-forwarded-for': `10.${attempt}.0.2, 104.28.${attempt}.8`,
      'x-customer-phone': '5095550108',
    };
    if (cookie) headers.cookie = cookie;
    const response = await login(base, 'nope!', headers);
    const issued = response.headers.getSetCookie().find((value) => value.startsWith('ro_login='));
    if (issued) cookie = issued.split(';')[0];
    assert.equal(response.status, attempt < 5 ? 401 : 429, String(attempt));
  }
  const keys = [...logs.join('\n').matchAll(/source=login-cookie key=(ip…[0-9a-f]{8})/g)].map((match) => match[1]);
  assert.equal(keys.length, 6);
  assert.equal(new Set(keys).size, 1);
  assert.equal(logs.join('\n').includes('5095550108'), false);
  assert.equal(logs.join('\n').includes('104.28.0.30'), false);
});
