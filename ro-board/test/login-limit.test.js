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
const address = (...octets) => octets.join('.');

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, 'localhost', () => resolve(server.address().port));
  });
}

function login(base, passcode, headers = {}) {
  return fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ passcode }),
  });
}

test('the client limit allows five failures and logs only fixed fields', async (t) => {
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
  const base = `http://localhost:${port}`;
  t.after(() => {
    Object.assign(console, original);
    return new Promise((resolve) => server.close(resolve));
  });

  const client = address(203, 0, 113, 50);
  const opened = await login(base, '  p@ss!word  ', { 'cf-connecting-ip': client });
  assert.equal(opened.status, 200);
  const cookie = opened.headers.getSetCookie()[0].split(';')[0];

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const response = await login(base, attempt === 5 ? 'p@ss!word' : 'nope!', {
      'x-forwarded-for': [address(198, 51, 100, attempt), address(10, 0, 0, attempt)].join(', '),
      'cf-connecting-ip': client,
      'x-fixture-private': 'test:private-header-value',
    });
    assert.equal(response.status, attempt < 5 ? 401 : 429, String(attempt));
  }
  const rendered = logs.join('\n');
  assert.equal(rendered.includes('p@ss!word'), false);
  assert.equal(rendered.includes('nope!'), false);
  assert.equal(rendered.includes(client), false);
  assert.equal(rendered.includes(address(198, 51, 100)), false);
  assert.equal(rendered.includes('x-fixture-private'), false);
  assert.equal(rendered.includes('test:private-header-value'), false);
  assert.equal(logs.length, 12);
  for (const [attempt, line] of logs.entries()) {
    const status = attempt < 5 ? 401 : 429;
    assert.match(line, new RegExp(`^ro-board login failed source=cf-connecting-ip key=[0-9a-f]{16} status=${status}$`));
  }
  const board = await fetch(`${base}/api/board`, { headers: { cookie } });
  assert.equal(board.status, 200);
});
