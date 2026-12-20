// runs dist/service.js the way tizenbrew 2.0.5 does (service-nextgen/service/utils/serviceLauncher.js):
// a vm context with a copy of the globals, tizenbrew's require, its tizen object and a fresh module.
// it also stands in for tizenbrew's module proxy on 127.0.0.1:8081, serving this repo from disk
// instead of jsdelivr, so the page gets the same origin it has on the tv.
// run it with the tv's node: node 18.18.2 on tizen 9
'use strict';

const vm = require('vm');
const fs = require('fs');
const path = require('path');
const http = require('http');

const root = path.join(__dirname, '..');
// on the mac the read-only log port stays on loopback
process.env.HUSH_TV_LAN_HOST = process.env.HUSH_TV_LAN_HOST || '127.0.0.1';
const moduleName = process.env.MODULE_NAME || 'gh/notalim/hush-tv';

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
  try {
    vm.runInContext(script, context);
    return { context, hasCrashed: false, error: null };
  } catch (e) {
    return { context, hasCrashed: true, error: e };
  }
}

const types = { html: 'text/html', js: 'application/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', png: 'image/png' };
http
  .createServer((req, res) => {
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
  .listen(8081, '127.0.0.1', () => console.log('[tizenbrew stand-in] module proxy on 127.0.0.1:8081, node ' + process.version));

const service = startService(path.join(root, 'dist', 'service.js'));
console.log('[tizenbrew stand-in] service started, hasCrashed=' + service.hasCrashed + (service.error ? ' error=' + service.error.stack : ''));
