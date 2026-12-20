// the proof of concept, end to end on the mac: the service under the tv's node in tizenbrew's sandbox,
// the page at tizenbrew's origin in chromium at 1920x1080, one miruro search, one episode, played through
// the service's proxy with hls.js. prints what the page saw and the service's log
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';

const NODE = process.env.TV_NODE || 'node';
const QUERY = process.env.QUERY || 'frieren';
const EP = process.env.EP || '1';
const BROWSER = process.env.BROWSER || 'chromium';
const WATCH = Number(process.env.WATCH || 30);
const SVC = 'http://127.0.0.1:8797';
const out = new URL('./out/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const harness = spawn(NODE, [new URL('./tizenbrew-sandbox.cjs', import.meta.url).pathname], { stdio: ['ignore', 'pipe', 'pipe'] });
let harnessLog = '';
harness.stdout.on('data', (d) => (harnessLog += d));
harness.stderr.on('data', (d) => (harnessLog += d));
const stop = () => harness.kill();

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(SVC + '/health');
      if (r.ok) return r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('service never answered\n' + harnessLog);
}

try {
  const health = await waitHealth();
  console.log('health', JSON.stringify(health));
  const browser = await (BROWSER === 'webkit' ? webkit : chromium).launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('console', (m) => m.type() === 'error' && console.log('page console:', m.text()));
  const url = `http://127.0.0.1:8081/module/${encodeURIComponent('gh/notalim/hush-tv')}/app/index.html?auto=${encodeURIComponent(QUERY)}&ep=${EP}${process.env.CAP ? `&cap=${process.env.CAP}` : ""}`;
  console.log('open', url);
  await page.goto(url);
  const deadline = Date.now() + 120000;
  let poc;
  while (Date.now() < deadline) {
    poc = await page.evaluate(() => window.__poc);
    if (poc.frame && poc.frame.time > WATCH) break;
    if (poc.errors.length && !poc.play) break;
    await page.waitForTimeout(1000);
  }
  await page.screenshot({ path: out + `poc-${BROWSER}.png` });
  console.log('poc', JSON.stringify(poc, null, 1));
  writeFileSync(out + `poc-${BROWSER}.json`, JSON.stringify(poc, null, 1));
  const serviceLog = await (await fetch(SVC + '/api/log')).text();
  console.log('--- service log\n' + serviceLog);
  await browser.close();
  const played = poc.frame && poc.frame.time > WATCH;
  console.log(played ? `PLAYED ${poc.frame.width}x${poc.frame.height} for ${Math.round(poc.frame.time)} s` : 'DID NOT PLAY');
  process.exitCode = played ? 0 : 1;
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  console.log('--- harness\n' + harnessLog.split('\n').filter((l) => !l.includes('/api/log')).slice(0, 12).join('\n'));
  stop();
}
