// the first tv run, in the sandbox. tizenbrew's service and every module service share one node process
// (samsung's wrt-service, node 18 on tizen 9), and tizenbrew 2.0.5 can't start its service again on
// tizen 9: once that process dies, its page loops on "Service started." until the tv restarts.
// so the test checks that nothing here can end that process, and that opening the module again and
// again never starts a second copy:
//   1. the page opened with no service yet: it shows the problem, retries with backoff, never reloads
//   2. the page opened 20 times in a row, each with tizenbrew's LaunchModule
//   3. the service started 20 more times in fresh contexts of the same process
//   4. an uncaught exception and an unhandled rejection from another service in the same process
//   5. three errors inside this service: the kill switch closes its ports, the host keeps running
// TV_NODE picks the node; MODULE_ROOT and SERVICE_FILE run another tree (an older tag) in the same rig
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const NODE = process.env.TV_NODE || 'node';
const SVC = 'http://127.0.0.1:8797';
const TB = 'http://127.0.0.1:8081';
const LAUNCHES = Number(process.env.LAUNCHES || 20);
const PAGE = `${TB}/module/${encodeURIComponent('gh/notalim/hush-tv')}/app/index.html`;
const out = new URL('./out/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const env = Object.assign({}, process.env, { SKIP_START: '1' });
const host = spawn(NODE, [new URL('./tizenbrew-sandbox.cjs', import.meta.url).pathname], { stdio: ['ignore', 'pipe', 'pipe'], env });
let hostLog = '';
let hostExit = null;
host.stdout.on('data', (d) => (hostLog += d));
host.stderr.on('data', (d) => (hostLog += d));
host.on('exit', (code, signal) => (hostExit = { code, signal }));

let failed = 0;
const check = (name, ok, detail) => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
  return r.json();
};
const text = async (url) => (await fetch(url, { signal: AbortSignal.timeout(3000) })).text();
const alive = () => hostExit === null;
const health = async () => {
  try {
    return await json(SVC + '/health');
  } catch {
    return null;
  }
};
const portListeners = (port) => {
  try {
    return execFileSync('lsof', ['-nP', '-a', '-p', String(host.pid), `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim().split('\n').slice(1).length;
  } catch {
    return 0;
  }
};
const startedLines = (log) => log.split('\n').filter((l) => / on 127\.0\.0\.1:8797/.test(l)).length;

let browser;
try {
  for (let i = 0; i < 40 && !hostLog.includes('module proxy'); i++) await sleep(100);
  check('host up', alive(), hostLog.split('\n')[0]);
  browser = await chromium.launch();

  // 1. no service yet
  {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    let loads = 0;
    page.on('load', () => loads++);
    await page.goto(PAGE);
    await sleep(7500);
    await page.screenshot({ path: out + 'relaunch-no-service.png' });
    const pill = await page.textContent('#service');
    const retry = await page.isVisible('#retry');
    check('page without a service: says so', /not answering|didn't answer|not running/i.test(pill), JSON.stringify(pill));
    check('page without a service: Retry button shown', retry);
    check('page without a service: never reloads itself', loads === 1, loads + ' loads in 7.5 s');
    const tries = await page.evaluate(() => (window.__poc && window.__poc.healthTries) || null);
    check('page without a service: backs off (2 s, then 4 s)', tries === null || (tries >= 2 && tries <= 3), 'health tries in 7.5 s: ' + tries);
    await json(TB + '/__tb/launch');
    if (retry) await page.click('#retry');
    await page.waitForFunction(() => window.__poc && window.__poc.service, null, { timeout: 15000 }).catch(() => {});
    const svc = await page.evaluate(() => window.__poc && window.__poc.service);
    check('page connects once the service is up', !!svc, svc ? 'service ' + svc.version : 'no answer');
    check('page still has one load', loads === 1, loads + ' loads');
    await page.close();
  }

  // 2. open the module page 20 times, the way tizenbrew does: LaunchModule, then the page
  let first = await health();
  let starts = 0;
  let loads = 0;
  for (let i = 0; i < LAUNCHES && alive(); i++) {
    const r = await json(TB + '/__tb/launch');
    if (r.started) starts++;
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    page.on('load', () => loads++);
    await page.goto(PAGE);
    await page.waitForFunction(() => window.__poc && window.__poc.service, null, { timeout: 10000 }).catch(() => {});
    await page.close();
  }
  check(`page opened ${LAUNCHES} times: host alive`, alive(), hostExit ? JSON.stringify(hostExit) : '');
  check(`page opened ${LAUNCHES} times: tizenbrew started the service again 0 times`, starts === 0, starts + ' starts');
  check(`page opened ${LAUNCHES} times: ${LAUNCHES} loads, no reloads`, loads === LAUNCHES, loads + ' loads');

  // 3. the service started 20 more times in fresh contexts of the same process
  for (let i = 0; i < LAUNCHES && alive(); i++) {
    await json(TB + '/__tb/start').catch(() => {});
    await sleep(100);
  }
  await sleep(1500);
  const after = alive() ? await health() : null;
  const status = alive() ? await json(TB + '/__tb/status') : null;
  check(`service started ${LAUNCHES} more times: host alive`, alive(), hostExit ? JSON.stringify(hostExit) : '');
  check(`service started ${LAUNCHES} more times: one listener on 8797`, status && status.listening8797 === 1 && portListeners(8797) === 1, status ? `${status.listening8797} in process, ${portListeners(8797)} by lsof` : '');
  check(`service started ${LAUNCHES} more times: the first copy still serves`, after && first && after.uptime >= first.uptime && (after.instance === undefined || after.instance === first.instance), after ? `uptime ${first && first.uptime} -> ${after.uptime} s` : 'no answer');
  const log1 = alive() ? await text(SVC + '/api/log').catch(() => '') : '';
  check('"started" logged once', startedLines(log1) === 1, startedLines(log1) + ' times');

  // 4. another service in the same process throws, and leaves a rejection unhandled
  await json(TB + '/__tb/fault?kind=reject&in=host').catch(() => {});
  await sleep(800);
  check('unhandled rejection in another service: host alive', alive(), hostExit ? JSON.stringify(hostExit) : '');
  if (alive()) {
    await json(TB + '/__tb/fault?kind=throw&in=host').catch(() => {});
    await sleep(800);
  }
  check('uncaught exception in another service: host alive', alive(), hostExit ? JSON.stringify(hostExit) : '');
  check('errors in another service: this service keeps serving', alive() && !!(await health()));

  // 5. three errors inside this service within 60 s
  for (const kind of ['throw', 'reject', 'throw']) {
    if (!alive()) break;
    await json(TB + '/__tb/fault?kind=' + kind + '&in=service').catch(() => {});
    await sleep(600);
  }
  await sleep(1000);
  const tripped = alive() ? await json(TB + '/__tb/status') : null;
  check('3 errors in this service: host alive', alive(), hostExit ? JSON.stringify(hostExit) : '');
  check('3 errors in this service: its ports are closed', tripped && tripped.listening8797 === 0 && tripped.listening8798 === 0 && !(await health()), tripped ? `${tripped.listening8797} on 8797, ${tripped.listening8798} on 8798` : '');
  if (alive()) await json(TB + '/__tb/start').catch(() => {});
  await sleep(1500);
  const idle = alive() ? await json(TB + '/__tb/status') : null;
  check('after the kill switch, a new start stays idle', idle && idle.listening8797 === 0, idle ? idle.listening8797 + ' on 8797' : '');
  check('tizenbrew stand-in still answers', alive() && (await text(TB + '/').catch(() => '')) === '127.0.0.1');
} catch (e) {
  check('run', false, e.stack);
} finally {
  if (browser) await browser.close();
  console.log(hostExit ? `host process ended: ${JSON.stringify(hostExit)}` : 'host process still running');
  host.kill();
  const tail = hostLog.split('\n').filter((l) => l.trim() && !l.includes('/api/log') && !l.includes(' page ')).slice(-14);
  console.log('--- host output (tail)\n' + tail.join('\n'));
  console.log(failed ? `${failed} checks FAILED` : 'all checks passed');
  process.exitCode = failed ? 1 : 0;
}
