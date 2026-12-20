// runs dist/service.js the way tizenbrew 2.0.5 does (service-nextgen/service/utils/serviceLauncher.js):
// a vm context with a copy of the globals, tizenbrew's require, its tizen object and a fresh module.
// it also stands in for tizenbrew's module proxy on 127.0.0.1:8081, serving this repo from disk
// instead of jsdelivr, so the page gets the same origin it has on the tv.
// run it with the tv's node: node 18.18.2 on tizen 9
//
// like tizenbrew's index.js, it keeps a map of started services and starts this module's service on
// LaunchModule only when the map has no entry for it, or the entry crashed while loading.
// test routes on 8081, all GET:
//   /__tb/launch          what tizenbrew does when the module is opened (LaunchModule)
//   /__tb/start           start the service again in a fresh context, as a second tizenbrew instance would
//   /__tb/fault?kind=throw|reject&in=host|service
//                         an uncaught exception or an unhandled rejection, in the host (another service
//                         sharing the process) or inside this service's context
//   /__tb/status          the service map and the servers listening in this process
// env: SKIP_START=1 starts nothing until /__tb/launch; MODULE_ROOT and SERVICE_FILE pick another tree
'use strict';

const vm = require('vm');
const fs = require('fs');
const net = require('net');
const path = require('path');
const http = require('http');

const root = path.resolve(process.env.MODULE_ROOT || path.join(__dirname, '..'));
const serviceFile = path.resolve(process.env.SERVICE_FILE || path.join(root, 'dist', 'service.js'));
// on the mac the read-only log port stays on loopback
process.env.HUSH_TV_LAN_HOST = process.env.HUSH_TV_LAN_HOST || '127.0.0.1';
const moduleName = process.env.MODULE_NAME || 'gh/notalim/hush-tv';
const services = new Map();
let contexts = 0;

function startService(file) {
  const sandbox = {};
  Object.getOwnPropertyNames(global).forEach((prop) => {
    const disAllowed = ['services', 'module', 'global', 'inDebug', 'currentClient', 'currentModule'];
    if (disAllowed.indexOf(prop) >= 0) return;
    sandbox[prop] = global[prop];
  });
  sandbox['require'] = require;
  sandbox['tizen'] = global.tizen;
  sandbox['module'] = { exports: {} };
  const script = fs.readFileSync(file, 'utf8');
  const context = vm.createContext(sandbox);
  contexts += 1;
  try {
    vm.runInContext(script, context);
    return { context, hasCrashed: false, error: null };
  } catch (e) {
    return { context, hasCrashed: true, error: e };
  }
}

// tizenbrew 2.0.5, index.js, Events.LaunchModule
function launch() {
  const current = services.get(moduleName);
  if (current && !current.hasCrashed) return false;
  services.delete(moduleName);
  services.set(moduleName, startService(serviceFile));
  return true;
}

function listeners(port) {
  return process._getActiveHandles().filter((h) => {
    if (!(h instanceof net.Server)) return false;
    const a = h.address();
    return a && typeof a === 'object' && a.port === port;
  }).length;
}

function testRoute(req, res) {
  const url = new URL(req.url, 'http://local');
  const reply = (body) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === '/__tb/launch') return reply({ started: launch(), contexts });
  if (url.pathname === '/__tb/start') {
    services.set(moduleName + '#' + contexts, startService(serviceFile));
    return reply({ started: true, contexts });
  }
  if (url.pathname === '/__tb/fault') {
    const kind = url.searchParams.get('kind');
    const where = url.searchParams.get('in') || 'host';
    const body = kind === 'reject' ? "Promise.reject(new Error('injected unhandled rejection'))" : "setTimeout(function () { throw new Error('injected uncaught exception'); }, 0)";
    const service = services.get(moduleName);
    if (where === 'service' && service && service.context) {
      // named like the bundle, so the stack frames point at the service
      vm.runInContext(body + '\n//# sourceURL=hush-tv/dist/service.js', service.context);
    } else {
      vm.runInThisContext(body + '\n//# sourceURL=another-service.js');
    }
    return reply({ injected: kind, in: where });
  }
  if (url.pathname === '/__tb/status') {
    return reply({
      pid: process.pid,
      node: process.version,
      contexts,
      services: Array.from(services.entries()).map(([name, s]) => ({ name, hasCrashed: s.hasCrashed, error: s.error ? String(s.error) : null })),
      listening8797: listeners(8797),
      listening8798: listeners(8798),
    });
  }
  res.writeHead(404);
  res.end('no such test route');
}

const types = { html: 'text/html', js: 'application/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', png: 'image/png' };
http
  .createServer((req, res) => {
    if (req.url.startsWith('/__tb/')) return testRoute(req, res);
    const prefix = '/module/' + encodeURIComponent(moduleName) + '/';
    if (!req.url.startsWith(prefix)) {
      res.end('127.0.0.1');
      return;
    }
    const rel = decodeURIComponent(req.url.slice(prefix.length).split('?')[0]);
    const file = path.join(root, rel);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file).slice(1)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  })
  .listen(8081, '127.0.0.1', () => console.log('[tizenbrew stand-in] module proxy on 127.0.0.1:8081, node ' + process.version + ', serving ' + root));

process.on('exit', (code) => console.log('[tizenbrew stand-in] host process exiting, code ' + code));

if (!process.env.SKIP_START) {
  launch();
  const service = services.get(moduleName);
  console.log('[tizenbrew stand-in] service started, hasCrashed=' + service.hasCrashed + (service.error ? ' error=' + service.error.stack : ''));
}
