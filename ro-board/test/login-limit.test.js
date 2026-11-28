import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DEMO_MODE = '1';
process.env.APP_PASSCODE = 'p@ss!word';
process.env.SESSION_SECRET = 'test-secret-test-secret';
process.env.LOGIN_FAIL_DELAY_MS = '0';
process.env.SHEET_TAB = '';
delete process.env.SHEET_ID;
delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;

const { createServer } = await import('../server.js?case=login-limit');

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

test('a spoofed X-Forwarded-For chain still hits 429, and the passcode is not logged', async (t) => {
  const logs = [];
  const original = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  for (const level of Object.keys(original)) {
    console[level] = (...args) => {
      logs.push(args.map((part) => String(part)).join(' '));
    };
  }
  const server = createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  t.after(() => {
    Object.assign(console, original);
    return new Promise((resolve) => server.close(resolve));
  });

  const opened = await login(base, '  p@ss!word  ', { 'cf-connecting-ip': '203.0.113.9' });
  assert.equal(opened.status, 200);

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const response = await login(base, attempt === 5 ? 'p@ss!word' : 'nope!', {
      'x-forwarded-for': `198.51.100.${attempt}, 10.0.0.${attempt}`,
      'cf-connecting-ip': '203.0.113.50',
    });
    assert.equal(response.status, attempt < 5 ? 401 : 429, String(attempt));
  }
  const rendered = logs.join('\n');
  assert.equal(rendered.includes('p@ss!word'), false);
  assert.equal(rendered.includes('nope!'), false);
  assert.match(rendered, /source=cf-connecting-ip/);
  assert.match(rendered, /key=203\.0…[0-9a-f]{8}/);
  assert.equal(rendered.includes('203.0.113.50'), false);
  assert.equal(rendered.includes('198.51.100'), false);
});
