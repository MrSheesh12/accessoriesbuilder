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
    if (!/ PT$/.test(updated)) throw new Error(`missing PT stamp: ${updated}`);
    const bucketCount = await page.$$eval('[data-bucket]', (nodes) => nodes.length);
    if (bucketCount < 8) throw new Error(`expected every bucket chip, saw ${bucketCount}`);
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
    await page.click('#clear-flags');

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
    const oldPartial = await page.$eval('[data-ro="900103"] button.card', (node) => node.click());
    await page.waitForSelector('[data-ro="900103"] [data-pay-checked]');
    const oldClass = await page.$eval('[data-ro="900103"] [data-pay-checked]', (node) => node.className);
    if (!oldClass.includes('old')) throw new Error(oldClass);
    void oldPartial;
    const paid = await page.$eval('[data-ro="900105"]', (node) => ({
      text: node.innerText,
      paid: Boolean(node.querySelector('.pay-sq.paid')),
    }));
    if (!paid.paid || !paid.text.includes('$0.00')) throw new Error(paid.text);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    if (overflow) throw new Error('page scrolls sideways');

    await page.click('#refresh');
    await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh');
    await page.waitForSelector('#stale-banner');
    await page.evaluate(() => {
      const open = document.querySelector('#detail');
      open?.closest('[data-ro]')?.querySelector('button.card')?.click();
    });
    await page.waitForFunction(() => !document.querySelector('#detail'));
    await page.screenshot({ path: path.join(artifacts, 'ro-board-list.png') });

    await page.click('[data-ro="900101"] button.card');
    await page.waitForSelector('#detail');
    const detailText = await page.$eval('#detail', (node) => node.innerText);
    for (const expected of ['UPFIT mud flaps', 'IAM', '$550.00', '(509) 555-0142']) {
      if (!detailText.includes(expected)) throw new Error(`900101 detail missing ${expected}`);
    }
    if (detailText.includes('Est. gross')) throw new Error('gross is visible while SHOW_GROSS is off');
    const tel = await page.$eval('#detail a[href^="tel:"]', (node) => node.getAttribute('href'));
    if (tel !== 'tel:+15095550142') throw new Error(tel);
    await page.click('#copy-ro');
    await page.waitForFunction(() => document.querySelector('#copy-ro')?.textContent === 'Copied');
    const copied = await page.evaluate(async () => navigator.clipboard.readText());
    if (copied !== '900101') throw new Error(`copied ${copied}`);
    await page.screenshot({ path: path.join(artifacts, 'ro-board-detail.png') });
    await page.click('[data-ro="900101"] button.card');
    await setSearch(page, '0142');
    await page.waitForFunction(() => document.body.innerText.includes('📞 0142'));
    await setSearch(page, '', 'search');
    await page.waitForFunction(() => document.querySelectorAll('#list [data-ro]').length > 2);
    await setSearch(page, 'Hale');
    await page.waitForFunction(() => document.querySelectorAll('#list [data-ro]').length === 2);
    await setSearch(page, '(509) 555-0142');
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll('#list [data-ro]')];
      return cards.length === 1 && cards[0].dataset.ro === '900101';
    });
    await page.screenshot({ path: path.join(artifacts, 'ro-board-search.png') });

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
      const response = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (response.ok) return;
    } catch {
      // server still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start\n${logs}`);
}
