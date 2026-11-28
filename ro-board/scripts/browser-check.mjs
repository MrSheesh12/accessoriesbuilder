import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { bucketCounts, parseGrid, presentRos } from '../lib/parse.js';
import { SAMPLE_UPDATED, sampleGrid } from '../lib/sample.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 4173;
const origin = `http://localhost:${port}`;
const passcode = randomUUID();
const artifacts = process.env.BROWSER_CHECK_ARTIFACTS;
const chrome = process.env.CHROME_PATH
  || ['/usr/bin/chromium', '/usr/local/bin/google-chrome'].find(existsSync);
const phone = { area: '509', exchange: '555', local: '0142' };
const phoneText = `(${phone.area}) ${phone.exchange}-${phone.local}`;
const telTarget = `tel:+1${phone.area}${phone.exchange}${phone.local}`;
const unassignedOrders = ['900197', '900198'];

const child = spawn(process.execPath, ['server.js'], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    DEMO_MODE: '1',
    DEMO_SNAPSHOT_AT: SAMPLE_UPDATED,
    APP_PASSCODE: passcode,
    SESSION_SECRET: randomBytes(32).toString('hex'),
    SHOW_GROSS: '0',
    LOGIN_FAIL_DELAY_MS: '0',
    NODE_ENV: 'test',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let logs = '';
child.stdout.on('data', (chunk) => {
  logs += chunk.toString();
});
child.stderr.on('data', (chunk) => {
  logs += chunk.toString();
});

try {
  await waitForHealth();
  if (artifacts) await mkdir(artifacts, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  try {
    const context = browser.defaultBrowserContext();
    await context.overridePermissions(origin, ['clipboard-read', 'clipboard-write']);
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await configureBoardResponses(page);
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });

    const size = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    if (size.width !== 390 || size.height !== 844) {
      throw new Error(`expected 390x844, got ${size.width}x${size.height}`);
    }

    await page.waitForSelector('#retry');
    await page.click('#retry');
    await page.waitForSelector('#passcode');
    const field = await page.$eval('#passcode', (node) => ({
      type: node.getAttribute('type'),
      autocomplete: node.getAttribute('autocomplete'),
      autocapitalize: node.getAttribute('autocapitalize'),
      autocorrect: node.getAttribute('autocorrect'),
      spellcheck: node.getAttribute('spellcheck'),
      inputmode: node.getAttribute('inputmode'),
      pattern: node.getAttribute('pattern'),
      fontSize: getComputedStyle(node).fontSize,
    }));
    if (field.type !== 'password') throw new Error(`type ${field.type}`);
    if (field.autocomplete !== 'current-password') throw new Error(`autocomplete ${field.autocomplete}`);
    if (field.autocapitalize !== 'off') throw new Error(`autocapitalize ${field.autocapitalize}`);
    if (field.autocorrect !== 'off') throw new Error(`autocorrect ${field.autocorrect}`);
    if (field.spellcheck !== 'false') throw new Error(`spellcheck ${field.spellcheck}`);
    if (field.inputmode || field.pattern) throw new Error(`numeric constraint ${field.inputmode} ${field.pattern}`);
    if (field.fontSize !== '16px') throw new Error(`font ${field.fontSize}`);
    await submitPasscode(page, 'wrong-pass');
    await page.waitForFunction(() => /did not match/i.test(document.querySelector('#login-error')?.textContent || ''));
    const loginError = await page.$eval('#login-error', (node) => node.textContent);
    if (!/did not match/i.test(loginError)) throw new Error(`unexpected login error: ${loginError}`);

    await submitPasscode(page, passcode);
    await page.waitForSelector('#list [data-ro="900101"]');
    await page.waitForSelector('#stale-banner');
    const stale = await page.$eval('#stale-banner', (node) => node.textContent);
    if (!/7:30 AM PT/.test(stale)) throw new Error(`missing stale copy: ${stale}`);
    const updated = await page.$eval('#updated', (node) => node.textContent);
    if (!/^Updated .+ PT$/.test(updated)) throw new Error(`missing PT stamp: ${updated}`);
    const bucketCount = await page.$$eval('[data-bucket]', (nodes) => nodes.length);
    if (bucketCount < 8) throw new Error(`expected every bucket chip, saw ${bucketCount}`);
    const unassigned = await page.$$eval('[data-bucket="unassigned"] + .panel-body [data-ro]', (nodes) => (
      nodes.map((node) => node.dataset.ro).sort().join(',')
    ));
    if (unassigned !== unassignedOrders.join(',')) throw new Error('blank and unknown stages did not appear under Unassigned');
    await setSearch(page, 'zzzz-no-such');
    await page.waitForSelector('#empty-state');
    const empty = await page.$eval('#empty-state', (node) => node.textContent);
    if (!/match/i.test(empty)) throw new Error(empty);
    await setSearch(page, '');

    const approval = await page.$eval('[data-bucket="approval-waiting"]', (node) => ({
      text: node.textContent,
      count: Number(node.dataset.count),
      rows: node.parentElement.querySelectorAll('[data-ro]').length,
    }));
    if (!approval.text.includes('II · Approval & Waiting')) throw new Error(approval.text);
    if (approval.count !== approval.rows) throw new Error(`panel count ${approval.count} rows ${approval.rows}`);
    await checkSearchExpandsPanel(page);
    const flagged = await page.$eval('[data-ro="900102"] .ro-num', (node) => ({
      tone: node.className,
      text: node.textContent,
    }));
    if (!flagged.tone.includes('flagged') || !flagged.text.includes('⚑')) throw new Error(JSON.stringify(flagged));

    await page.click('[data-flag="no_prices"]');
    await page.click('[data-flag="wrong_labor_type"]');
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll('#list [data-ro]')];
      return cards.length === 1 && cards[0].dataset.ro === '900102';
    });
    await setSearch(page, '9001');
    await page.waitForFunction(() => /Filters show 1 of \d+ matching ROs\./.test(document.querySelector('#filter-status')?.textContent || ''));
    await page.click('#clear-flags');
    await setSearch(page, '');
    await checkMyAdvisor(page);

    await setSearch(page, 'A00951');
    await page.waitForFunction(() => document.querySelector('#list [data-ro]')?.dataset.ro === '900102');
    await setSearch(page, 'Morgan');
    await page.waitForFunction(() => document.querySelector('#list [data-ro]')?.dataset.ro === '900101');
    await setSearch(page, '');

    const unknown = await page.$eval('[data-ro="900106"]', (node) => node.innerText);
    if (!unknown.includes('Unknown customer')) throw new Error(unknown);
    if (!unknown.includes('⚑')) throw new Error(unknown);
    const blankVehicle = await page.$eval('[data-ro="900107"]', (node) => node.innerText);
    if (!blankVehicle.includes('Unknown vehicle')) throw new Error(blankVehicle);
    await page.click('[data-ro="900104"] button.card');
    await page.waitForSelector('[data-ro="900104"] [data-pay-checked]');
    const partial = await page.$eval('[data-ro="900104"]', (node) => node.innerText);
    if (!partial.includes('Payment checked Nov 18')) throw new Error(partial);
    const lineParts = await page.$eval('#detail .line-card .line-parts', (node) => node.innerText);
    if (!lineParts.includes('Arrived') || !lineParts.includes('Nov 18')) throw new Error('line is missing its parts status or ETA');
    await page.$eval('[data-ro="900103"] button.card', (node) => node.click());
    await page.waitForSelector('[data-ro="900103"] [data-pay-checked]');
    const oldClass = await page.$eval('[data-ro="900103"] [data-pay-checked]', (node) => node.className);
    if (!oldClass.includes('old')) throw new Error(oldClass);
    const rowAndDetailTotals = await page.$eval('[data-ro="900103"]', (node) => ({
      row: node.querySelector('button.card .money').textContent,
      detail: node.querySelector('#detail .totals-grid').innerText,
    }));
    if (rowAndDetailTotals.row !== '$150.50' || !rowAndDetailTotals.detail.includes(rowAndDetailTotals.row)) {
      throw new Error('detail and row totals must agree with the three line items');
    }
    const paid = await page.$eval('[data-ro="900105"]', (node) => ({
      text: node.innerText,
      paid: Boolean(node.querySelector('.pay-sq.paid')),
    }));
    if (!paid.paid || !paid.text.includes('$0.00')) throw new Error(paid.text);

    await checkWidth(page);
    await checkRefreshRecoveryAndResume(page);
    await page.waitForSelector('#stale-banner');
    await page.evaluate(() => {
      const open = document.querySelector('#detail');
      open?.closest('[data-ro]')?.querySelector('button.card')?.click();
    });
    await page.waitForFunction(() => !document.querySelector('#detail'));
    if (artifacts) await page.screenshot({ path: path.join(artifacts, 'ro-board-list.png') });

    await page.click('[data-ro="900101"] button.card');
    await page.waitForSelector('#detail');
    const detailText = await page.$eval('#detail', (node) => node.innerText);
    for (const expected of ['UPFIT mud flaps', 'IAM', '$550.00']) {
      if (!detailText.includes(expected)) throw new Error(`900101 detail missing ${expected}`);
    }
    if (!detailText.includes(phoneText)) throw new Error('detail is missing the formatted phone');
    if (detailText.includes('Est. gross')) throw new Error('gross is visible while SHOW_GROSS is off');
    const tel = await page.$eval('#detail a[href^="tel:"]', (node) => node.getAttribute('href'));
    if (tel !== telTarget) throw new Error('detail contains an incorrect Call target');
    const top = await page.$eval('#detail', (node) => ({
      call: node.firstElementChild.querySelector('a')?.textContent,
      copy: node.firstElementChild.querySelector('#copy-ro')?.textContent,
      summary: node.querySelector('.detail-summary')?.innerText,
      datesBeforeLines: Boolean(node.querySelector('.detail-summary')?.compareDocumentPosition(node.querySelector('.line-card'))
        & Node.DOCUMENT_POSITION_FOLLOWING),
    }));
    if (!top.call?.startsWith('Call') || top.copy !== 'Copy RO' || !top.datesBeforeLines) {
      throw new Error('detail does not place Call, Copy RO, payment and dates before lines');
    }
    for (const expected of ['Unpaid', 'Open date', 'Promised date', 'Install date']) {
      if (!top.summary.includes(expected)) throw new Error(`detail summary missing ${expected}`);
    }
    await checkWidth(page);
    await page.click('#copy-ro');
    await page.waitForFunction(() => document.querySelector('#copy-ro')?.textContent === 'Copied');
    const copied = await page.evaluate(async () => navigator.clipboard.readText());
    if (copied !== '900101') throw new Error(`copied ${copied}`);
    if (artifacts) await page.screenshot({ path: path.join(artifacts, 'ro-board-detail.png') });
    await page.click('[data-ro="900101"] button.card');
    await setSearch(page, phone.local);
    await page.waitForFunction((lastFour) => document.body.innerText.includes(`📞 ${lastFour}`), {}, phone.local);
    await setSearch(page, '', 'search');
    await page.waitForFunction(() => document.querySelectorAll('#list [data-ro]').length > 2);
    await setSearch(page, 'Hale');
    await page.waitForFunction(() => document.querySelectorAll('#list [data-ro]').length === 2);
    await setSearch(page, phoneText);
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll('#list [data-ro]')];
      return cards.length === 1 && cards[0].dataset.ro === '900101';
    });
    if (artifacts) await page.screenshot({ path: path.join(artifacts, 'ro-board-search.png') });

    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    if (dark === 'rgb(231, 238, 235)') throw new Error(`dark mode did not apply: ${dark}`);

    await checkLogoutDuringRefresh(page);
    if (pageErrors.length) throw new Error(`Page errors: ${pageErrors.join(', ')}`);
  } finally {
    await browser.close();
  }
  console.log('browser check ok');
} catch (error) {
  console.error(logs);
  console.error(error);
  process.exitCode = 1;
} finally {
  if (!child.killed) child.kill('SIGTERM');
}

async function configureBoardResponses(page) {
  const grid = sampleGrid();
  for (const [index, ro] of unassignedOrders.entries()) {
    const row = { ro, bucket: index ? 'Unexpected stage' : '' };
    grid.push(grid[1].map((header) => row[header] || ''));
  }
  const { ros } = parseGrid(grid);
  const extraRows = presentRos(ros.filter((ro) => unassignedOrders.includes(ro.ro)), false);
  await page.evaluateOnNewDocument(({ extraRows, buckets, origin }) => {
    if (window !== window.top || location.origin !== origin) return;
    const fetchFromServer = window.fetch.bind(window);
    const check = { requests: [], mode: '', release: null };
    window.boardCheck = check;
    let initialFailure = !sessionStorage.getItem('board-check-initial-failure');
    window.fetch = async (input, options) => {
      const url = new URL(input, location.origin);
      if (url.pathname !== '/api/board') return fetchFromServer(input, options);
      check.requests.push(url.search);
      if (initialFailure || check.mode === 'fail') {
        initialFailure = false;
        sessionStorage.setItem('board-check-initial-failure', 'done');
        return Response.json({}, { status: 502 });
      }
      const mode = check.mode;
      const response = await fetchFromServer(input, options);
      if (!response.ok) return response;
      const board = await response.json();
      board.ros.push(...extraRows);
      board.buckets = buckets;
      if (mode === 'cached-warning') board.loadWarning = 'Could not load a new snapshot.';
      if (mode === 'hold') {
        return {
          ok: true,
          status: response.status,
          json: () => new Promise((resolve) => {
            check.release = () => resolve(board);
          }),
        };
      }
      return Response.json(board);
    };
  }, { extraRows, buckets: bucketCounts(ros), origin });
}

async function checkSearchExpandsPanel(page) {
  const approval = '[data-bucket="approval-waiting"]';
  const order = '[data-ro="900101"]';
  await page.click(approval);
  await page.waitForFunction((order) => !document.querySelector(order), {}, order);
  await setSearch(page, 'Morgan');
  await page.waitForSelector(order, { visible: true });
  await page.waitForFunction((approval) => document.querySelector(approval)?.getAttribute('aria-expanded') === 'true', {}, approval);
  await setSearch(page, '');
  await page.waitForFunction((approval) => document.querySelector(approval)?.getAttribute('aria-expanded') === 'false', {}, approval);
  await page.click(approval);
}

async function checkMyAdvisor(page) {
  const cardCount = () => page.$$eval('#list [data-ro]', (nodes) => nodes.length);
  const allOrders = await cardCount();
  await page.click('#my-advisor');
  await page.waitForSelector('#advisor-select');
  const names = await page.$$eval('#advisor-select option', (nodes) => nodes.map((node) => node.value));
  if (!names.includes('Pat Nguyen') || !names.includes('Chris Alvarez')) throw new Error('My advisor is missing sheet advisor names');
  await page.select('#advisor-select', 'Pat Nguyen');
  if (await page.$('#close-filters')) await page.click('#close-filters');
  const advisorOrders = await cardCount();
  if (advisorOrders !== 4 || await page.$('[data-ro="900102"]')) throw new Error('My advisor did not filter to the selected name');
  await page.click('#my-advisor');
  if (await cardCount() !== allOrders) throw new Error('one tap did not turn off the advisor filter');
  await page.click('#my-advisor');
  if (await cardCount() !== advisorOrders) throw new Error('one tap did not restore the saved advisor');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#my-advisor');
  if (await cardCount() !== advisorOrders) throw new Error('the advisor selection was lost on reload');
  await page.click('#my-advisor');
}

async function checkWidth(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  if (overflow) throw new Error('page scrolls sideways');
}

async function checkRefreshRecoveryAndResume(page) {
  for (const mode of ['fail', 'cached-warning']) {
    await page.evaluate((mode) => { window.boardCheck.mode = mode; }, mode);
    await page.click('#refresh');
    await page.waitForSelector('#retry', { visible: true });
    if (!await page.$('[data-ro="900101"]')) throw new Error('failed refresh hid the last board');
    await page.evaluate(() => { window.boardCheck.mode = ''; });
    await page.click('#retry');
    await page.waitForSelector('#retry', { hidden: true });
    await page.waitForSelector('#refresh:not([disabled])');
  }
  for (const event of ['visibilitychange', 'pageshow']) {
    const start = await page.evaluate((event) => {
      const before = window.boardCheck.requests.length;
      if (event === 'pageshow') window.dispatchEvent(new PageTransitionEvent(event, { persisted: true }));
      else document.dispatchEvent(new Event(event));
      return before;
    }, event);
    await page.waitForFunction((start) => window.boardCheck.requests.slice(start).includes('?refresh=1'), {}, start);
    await page.waitForSelector('#refresh:not([disabled])');
  }
}

async function checkLogoutDuringRefresh(page) {
  await page.evaluate(() => { window.boardCheck.mode = 'hold'; });
  await page.click('#refresh');
  await page.waitForFunction(() => window.boardCheck.release);
  const logoutResponse = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/logout');
  await page.click('#logout');
  if (!(await logoutResponse).ok()) throw new Error('logout failed');
  await page.waitForSelector('#passcode');
  const afterLogout = await page.evaluate(async () => {
    window.boardCheck.release();
    window.boardCheck.mode = '';
    const start = window.boardCheck.requests.length;
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return {
      stillSignedOut: Boolean(document.querySelector('#passcode')) && !document.querySelector('#list'),
      requestDuringResume: window.boardCheck.requests.length > start,
      status: (await fetch('/api/board')).status,
    };
  });
  if (!afterLogout.stillSignedOut || afterLogout.requestDuringResume || afterLogout.status !== 401) {
    throw new Error('a pending refresh or resume bypassed sign-out');
  }
}

async function setSearch(page, value, eventName = 'input') {
  await page.$eval('#search', (node, next, name) => {
    node.value = next;
    node.dispatchEvent(new Event(name, { bubbles: true }));
  }, value, eventName);
}

async function submitPasscode(page, value) {
  await page.waitForSelector('#passcode');
  await page.$eval('#passcode', (node, next) => {
    node.value = next;
  }, value);
  await page.click('#login-form button[type="submit"]');
}

async function waitForHealth() {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`server exited ${child.exitCode}\n${logs}`);
    try {
      const response = await fetch(`${origin}/healthz`);
      if (response.ok) return;
    } catch {
      // server still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start\n${logs}`);
}
