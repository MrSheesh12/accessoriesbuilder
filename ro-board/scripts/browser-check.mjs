import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 4173;
const passcode = 'browser-check-pass';
const artifacts = '/opt/cursor/artifacts';
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';

const child = spawn(process.execPath, ['server.js'], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    DEMO_MODE: '1',
    APP_PASSCODE: passcode,
    SESSION_SECRET: 'browser-check-secret',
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
  await mkdir(artifacts, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  try {
    const context = browser.defaultBrowserContext();
    await context.overridePermissions(`http://127.0.0.1:${port}`, ['clipboard-read', 'clipboard-write']);
    const page = await browser.newPage();
    page.on('pageerror', (error) => {
      console.error(`page error: ${error.message}`);
    });
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });

    const size = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    if (size.width !== 390 || size.height !== 844) {
      throw new Error(`expected 390x844, got ${size.width}x${size.height}`);
    }

    await page.waitForSelector('#passcode');
    const autocomplete = await page.$eval('#passcode', (node) => node.getAttribute('autocomplete'));
    if (autocomplete !== 'current-password') throw new Error(`autocomplete ${autocomplete}`);
    await submitPasscode(page, 'wrong-pass');
    await page.waitForFunction(() => /did not match/i.test(document.querySelector('#login-error')?.textContent || ''));
    const loginError = await page.$eval('#login-error', (node) => node.textContent);
    if (!/did not match/i.test(loginError)) throw new Error(`unexpected login error: ${loginError}`);

    await submitPasscode(page, passcode);
    await page.waitForSelector('#list [data-ro="930773"]');
    await page.waitForSelector('#stale-banner');
    const stale = await page.$eval('#stale-banner', (node) => node.textContent);
    if (!/7:30 AM PT/.test(stale)) throw new Error(`missing stale copy: ${stale}`);
    const updated = await page.$eval('#updated', (node) => node.textContent);
    if (!/ PT$/.test(updated)) throw new Error(`missing PT stamp: ${updated}`);
    const needsPricing = await page.$eval('[data-bucket="needs-pricing"]', (node) => node.textContent);
    if (!/0/.test(needsPricing)) throw new Error(`empty bucket missing 0: ${needsPricing}`);

    await page.click('[data-bucket="needs-pricing"]');
    await page.waitForSelector('#empty-state');
    const empty = await page.$eval('#empty-state', (node) => node.textContent);
    if (!/Needs pricing/.test(empty)) throw new Error(empty);
    await page.click('[data-bucket="needs-pricing"]');

    await page.click('[data-bucket="approval-waiting"]');
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll('#list [data-ro]')];
      return cards.length === 1 && cards[0].dataset.ro === '930773';
    });
    await page.click('[data-bucket="approval-waiting"]');

    await page.click('[data-flag="no_prices"]');
    await page.click('[data-flag="wrong_labor_type"]');
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll('#list [data-ro]')];
      return cards.length === 1 && cards[0].dataset.ro === '930951';
    });
    await page.click('#clear-flags');

    await setSearch(page, 'A00951');
    await page.waitForFunction(() => document.querySelector('#list [data-ro]')?.dataset.ro === '930951');
    await setSearch(page, 'Morgan');
    await page.waitForFunction(() => document.querySelector('#list [data-ro]')?.dataset.ro === '930773');
    await setSearch(page, '');

    const unknown = await page.$eval('[data-ro="931410"]', (node) => node.innerText);
    if (!unknown.includes('Unknown customer')) throw new Error(unknown);
    if (!unknown.includes('Placeholder customer (find real buyer)')) throw new Error(unknown);
    const blankVehicle = await page.$eval('[data-ro="931502"]', (node) => node.innerText);
    if (!blankVehicle.includes('Unknown vehicle')) throw new Error(blankVehicle);
    const partial = await page.$eval('[data-ro="931140"]', (node) => node.innerText);
    if (!partial.includes('Payment checked Nov 18')) throw new Error(partial);
    const oldPartial = await page.$eval('[data-ro="931088"] [data-pay-checked]', (node) => node.className);
    if (!oldPartial.includes('old')) throw new Error(oldPartial);
    const paid = await page.$eval('[data-ro="931301"]', (node) => node.innerText);
    if (!paid.includes('Paid') || !paid.includes('$0.00')) throw new Error(paid);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    if (overflow) throw new Error('page scrolls sideways');

    await page.click('#refresh');
    await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh');
    await page.waitForSelector('#stale-banner');
    await page.screenshot({ path: path.join(artifacts, 'ro-board-list.png') });

    await page.click('[data-ro="930773"] button.card');
    await page.waitForSelector('#detail');
    const detailText = await page.$eval('#detail', (node) => node.innerText);
    for (const expected of ['UPFIT mud flaps', 'IAM', '$500.01', '$49.99', 'Est. gross', '—']) {
      if (!detailText.includes(expected)) throw new Error(`930773 detail missing ${expected}`);
    }
    await page.click('#copy-ro');
    await page.waitForFunction(() => document.querySelector('#copy-ro')?.textContent === 'Copied');
    const copied = await page.evaluate(async () => navigator.clipboard.readText());
    if (copied !== '930773') throw new Error(`copied ${copied}`);
    await page.screenshot({ path: path.join(artifacts, 'ro-board-detail.png') });

    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    if (dark === 'rgb(231, 238, 235)') throw new Error(`dark mode did not apply: ${dark}`);

    const clicked = await page.evaluate(() => {
      const button = document.querySelector('#logout');
      if (!button) return document.body.innerText.slice(0, 600);
      button.click();
      return 'ok';
    });
    if (clicked !== 'ok') throw new Error(`logout missing:\n${clicked}`);
    await page.waitForSelector('#passcode');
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

async function setSearch(page, value) {
  await page.$eval('#search', (node, next) => {
    node.value = next;
    node.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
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
      const response = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (response.ok) return;
    } catch {
      // server still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start\n${logs}`);
}
