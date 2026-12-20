'use strict';

// hush tv's service. tizenbrew fetches this file (bundled as dist/service.js) from jsdelivr and runs it with
// vm.runInContext inside its own node service on the tv: node 18.18.2 on tizen 9, 14 on tizen 7, 12 on 6.x.
// it gets tizenbrew's require (node built-ins only), a copy of the globals and the service-side tizen object.
// it is never stopped: it lives as long as tizenbrew's service process, and it shares that process with
// tizenbrew (and, on tizen 6.5 and later, with every other app's service), so nothing here may throw
// out of a callback. guard.js holds the process-wide safety net and the kill switch

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const guard = require('./guard');
const net = require('./net');
const playlist = require('./playlist');
const miruro = require('./miruro');

// the build puts package.json's version here
const VERSION = typeof __HUSH_TV_VERSION__ !== 'undefined' ? __HUSH_TV_VERSION__ : 'dev';
const PORT = Number(process.env.HUSH_TV_PORT) || 8797;
const HOST = process.env.HUSH_TV_HOST || '127.0.0.1';
// a read-only window for the mac while testing on the tv: /log and /health on every interface.
// HUSH_TV_LAN_PORT=0 turns it off; the public release turns it off by default
const LAN_PORT = process.env.HUSH_TV_LAN_PORT === undefined ? 8798 : Number(process.env.HUSH_TV_LAN_PORT);
const LAN_HOST = process.env.HUSH_TV_LAN_HOST || '0.0.0.0';
const DATA_DIR = process.env.HUSH_TV_DATA || (typeof tizen !== 'undefined' ? '/home/owner/share/hush-tv' : path.join(os.tmpdir(), 'hush-tv'));
const KEY = crypto.randomBytes(32);
const INSTANCE = crypto.randomBytes(4).toString('hex');
const started = Date.now();
const log = guard.log;
const shared = guard.shared();
const lines = shared.lines;

// ---- signed proxy links: the upstream url, referer and origin travel in the path, so the port isn't an open proxy

function b64url(text) {
  return Buffer.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(blob) {
  return Buffer.from(blob.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

function sign(blob) {
  return crypto.createHmac('sha256', KEY).update(blob).digest('hex').slice(0, 24);
}

function link(url, kind, referer, origin) {
  const blob = b64url([url, referer || '', origin || ''].join('\n'));
  return '/api/anime/p/' + sign(blob) + '/' + blob + '.' + kind;
}

// ---- responses

function send(res, status, body, type, extra) {
  if (res.destroyed) return;
  if (res.headersSent) return res.end();
  const headers = Object.assign(
    {
      'Content-Type': type || 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
      'Cache-Control': 'no-store',
    },
    extra || {}
  );
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  headers['Content-Length'] = Buffer.byteLength(data);
  res.writeHead(status, headers);
  res.end(data);
}

// a failed request, caught in its promise chain: logged, not counted toward the kill switch, since it
// can't reach the process. only errors that escape a callback count (guard.safe, the process handlers)
function fail(res, error, status) {
  try {
    const message = error && error.message ? error.message : String(error);
    log('error ' + message);
    send(res, status || 502, { error: message });
  } catch (e) {
    guard.noteError('fail', e);
  }
}

// ---- storage probe: where lists and progress will live (milestone 3)

function storage() {
  const out = { dir: DATA_DIR, writable: false };
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const probe = path.join(DATA_DIR, '.probe');
    fs.writeFileSync(probe, String(Date.now()));
    fs.unlinkSync(probe);
    out.writable = true;
    if (fs.statfsSync) {
      const s = fs.statfsSync(DATA_DIR);
      out.freeMB = Math.round((s.bavail * s.bsize) / 1048576);
    }
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

function memoryMB() {
  try {
    return Math.round(process.memoryUsage().rss / 1048576);
  } catch (e) {
    return null;
  }
}

// app: 'hush-tv' is the signature a second copy and the page look for
function health() {
  return {
    ok: true,
    app: 'hush-tv',
    version: VERSION,
    instance: INSTANCE,
    state: shared.state,
    node: process.version,
    tizen: typeof tizen !== 'undefined',
    uptime: Math.round((Date.now() - started) / 1000),
    memoryMB: memoryMB(),
    recentErrors: shared.errors.length,
    storage: storage(),
  };
}

// ---- anime api (the same paths as Hush on the mac)

const validId = (id) => /^[A-Za-z0-9_-]{1,64}$/.test(id);
const validEpisode = (ep) => /^[0-9]{1,5}(\.[0-9]{1,3})?$/.test(ep);

function play(res, id, episode, mode) {
  const t0 = Date.now();
  miruro
    .resolveEpisode(id, episode, mode)
    .then((r) => {
      if (!r.sources.length) return send(res, 404, { error: 'no ' + mode + ' sources for this episode' });
      log('resolved ' + id + ' ep ' + episode + ' ' + r.mode + ': ' + r.sources.length + ' sources in ' + (Date.now() - t0) + ' ms, best ' + r.sources[0].provider + '/' + r.sources[0].server + ' ' + (r.sources[0].height || '?') + 'p');
      send(res, 200, {
        id: r.id,
        episode: r.episode,
        title: r.title,
        mode: r.mode,
        requested: r.requested,
        previous: r.previous,
        next: r.next,
        streams: r.sources.map((s) => ({
          url: link(s.url, s.hls ? 'm3u8' : 'mp4', s.referer, s.origin),
          subtitle: s.subtitle ? link(s.subtitle, 'vtt', s.referer, s.origin) : null,
          height: s.height,
          codecs: s.codecs,
          server: s.server,
          provider: s.provider,
          track: s.track,
        })),
      });
    })
    .catch((e) => fail(res, e));
}

// an open range on a whole file would pull it all; 8 MB at a time, players ask again for more
function capped(range) {
  const m = /^bytes=(\d+)-$/.exec(range || '');
  return m ? 'bytes=' + m[1] + '-' + (Number(m[1]) + 8388607) : range;
}

function proxy(req, res, signature, name) {
  const dot = name.lastIndexOf('.');
  const kind = dot > 0 ? name.slice(dot + 1) : '';
  const blob = dot > 0 ? name.slice(0, dot) : '';
  if (!playlist.CONTENT_TYPES[kind]) return send(res, 404, { error: 'unknown kind' });
  if (sign(blob) !== signature) return send(res, 403, 'bad link', 'text/plain');
  const fields = unb64url(blob).split('\n');
  if (fields.length !== 3 || !/^https?:\/\//.test(fields[0])) return send(res, 400, 'bad link', 'text/plain');
  const upstream = fields[0];
  const referer = fields[1];
  const origin = fields[2];
  const headers = miruro.headersFor(referer, origin);

  if (kind === 'm3u8' || kind === 'vtt') {
    return net
      .fetchText(upstream, { headers, timeout: 20000 })
      .then((r) => {
        if (r.status < 200 || r.status >= 300) return send(res, 502, 'upstream ' + r.status, 'text/plain');
        const body = kind === 'm3u8' ? playlist.rewrite(r.text, r.url, (u, k) => link(u, k, referer, origin)) : playlist.webVTT(r.text);
        send(res, 200, body, playlist.CONTENT_TYPES[kind]);
      })
      .catch((e) => fail(res, e));
  }

  if (req.headers.range) headers.Range = capped(req.headers.range);
  let upstreamRes = null;
  let closed = false;
  res.on(
    'close',
    guard.safe('proxy close', () => {
      closed = true;
      if (upstreamRes) upstreamRes.destroy();
    })
  );
  net
    .open(upstream, { headers, timeout: 20000 })
    .then((up) => {
      upstreamRes = up;
      up.on('error', () => res.destroy());
      if (closed) return up.destroy();
      const out = {
        'Content-Type': playlist.CONTENT_TYPES[kind],
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
        'Cache-Control': 'no-store',
      };
      if (kind !== 'ts' || up.statusCode !== 200) {
        // fmp4, keys, audio and whole files pass straight through, ranges included
        if (up.headers['content-length']) out['Content-Length'] = up.headers['content-length'];
        if (up.headers['content-range']) out['Content-Range'] = up.headers['content-range'];
        out['Accept-Ranges'] = 'bytes';
        res.writeHead(up.statusCode, out);
        up.pipe(res);
        return;
      }
      // transport stream: hold the first 70 kB to find a fake image header, then stream the rest
      const held = [];
      let size = 0;
      let decided = false;
      const decide = () => {
        decided = true;
        const head = Buffer.concat(held);
        const offset = playlist.transportStreamOffset(head);
        res.writeHead(200, out);
        res.write(offset ? head.slice(offset) : head);
      };
      up.on(
        'data',
        guard.safe('proxy data', (chunk) => {
          if (res.destroyed) return up.destroy();
          if (decided) return res.write(chunk);
          held.push(chunk);
          size += chunk.length;
          if (size >= 70000) decide();
        })
      );
      up.on(
        'end',
        guard.safe('proxy end', () => {
          if (res.destroyed) return;
          if (!decided) decide();
          res.end();
        })
      );
    })
    .catch((e) => fail(res, e));
}

// ---- router

// a url the page could not have sent is a 400, not an error of this service
function parse(raw) {
  try {
    const url = new URL(raw, 'http://local');
    return { url, parts: url.pathname.split('/').filter((p) => p).map((p) => decodeURIComponent(p)) };
  } catch (e) {
    return null;
  }
}

function route(req, res) {
  const parsed = parse(req.url);
  if (!parsed) return send(res, 400, { error: 'bad url' });
  const url = parsed.url;
  const parts = parsed.parts;

  if (req.method === 'OPTIONS') {
    return send(res, 204, '', 'text/plain', {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type',
    });
  }
  if (url.pathname === '/health') {
    return send(res, 200, health());
  }
  if (parts[0] === 'api' && parts[1] === 'log') {
    if (parts.length >= 3) {
      log('page ' + parts.slice(2).join('/').slice(0, 600));
      return send(res, 204, '', 'text/plain');
    }
    return send(res, 200, lines.join('\n') + '\n', 'text/plain; charset=utf-8');
  }
  if (parts[0] === 'api' && parts[1] === 'anime') {
    const action = parts[2];
    if (action === 'search') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return send(res, 400, { error: 'q is empty' });
      const t0 = Date.now();
      return miruro
        .search(q)
        .then((shows) => {
          log('search "' + q + '": ' + shows.length + ' shows in ' + (Date.now() - t0) + ' ms');
          send(res, 200, shows);
        })
        .catch((e) => fail(res, e));
    }
    if (action === 'episodes' && parts.length === 4 && validId(parts[3])) {
      return miruro
        .watchPage(parts[3], '1')
        .then((page) => send(res, 200, miruro.episodes(page)))
        .catch((e) => fail(res, e));
    }
    if (action === 'play' && parts.length === 5 && validId(parts[3]) && validEpisode(parts[4])) {
      return play(res, parts[3], parts[4], url.searchParams.get('mode') === 'dub' ? 'dub' : 'sub');
    }
    if (action === 'p' && parts.length === 5) return proxy(req, res, parts[3], parts[4]);
  }
  send(res, 404, { error: 'not found' });
}

// ---- start: once per process. a second copy (tizenbrew starts the service again in a fresh context
// after a load error, or a second tizenbrew instance shares the process) finds the first and stays idle

const sockets = new Set();
let server = null;
let lan = null;

function track(srv) {
  srv.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
}

// the kill switch's stop: both ports closed, open connections cut, upstream sockets freed
function stop() {
  [server, lan].forEach((srv) => {
    try {
      if (srv) srv.close();
    } catch (e) {}
  });
  sockets.forEach((socket) => {
    try {
      socket.destroy();
    } catch (e) {}
  });
  try {
    net.close();
  } catch (e) {}
}

function handler(where, routeFn) {
  return (req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});
    if (shared.state === 'tripped') return res.destroy();
    try {
      routeFn(req, res);
    } catch (e) {
      guard.noteError(where, e);
      try {
        send(res, 500, { error: 'internal error' });
      } catch (e2) {}
    }
  };
}

function lanRoute(req, res) {
  if (req.url === '/log') return send(res, 200, lines.join('\n') + '\n', 'text/plain; charset=utf-8');
  if (req.url === '/health') return send(res, 200, health());
  send(res, 404, { error: 'only /log and /health here' });
}

// who holds the port: 'free', 'ours' (a hush-tv /health answers) or 'other'
function probe(callback) {
  let done = false;
  const finish = guard.safe('probe', (result, detail) => {
    if (done) return;
    done = true;
    callback(result, detail);
  });
  try {
    const req = http.get({ host: HOST, port: PORT, path: '/health', agent: false, timeout: 2000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (body.length < 65536) body += chunk;
      });
      res.on('end', () => {
        let h = null;
        try {
          h = JSON.parse(body);
        } catch (e) {}
        if (h && h.app === 'hush-tv') finish('ours', h);
        else finish('other', 'HTTP ' + res.statusCode);
      });
      res.on('error', () => finish('other', 'broken answer'));
    });
    req.on('timeout', () => {
      req.destroy();
      finish('other', 'no answer in 2 s');
    });
    req.on('error', (e) => finish(e.code === 'ECONNREFUSED' ? 'free' : 'other', e.code || e.message));
  } catch (e) {
    finish('other', e.message);
  }
}

function idle(reason) {
  if (shared.state === 'starting') shared.state = shared.owner ? 'running' : 'idle';
  log(reason);
}

function listen() {
  server = http.createServer(handler('a request', route));
  track(server);
  server.on('clientError', (e, socket) => {
    try {
      socket.destroy();
    } catch (e2) {}
  });
  let listening = false;
  server.on('error', (e) => {
    if (listening) return guard.noteError('the server', e);
    server = null;
    idle(e.code === 'EADDRINUSE' ? 'port ' + PORT + ' was taken while starting; this copy stays idle' : 'could not open port ' + PORT + ' (' + (e.code || e.message) + '); idle');
  });
  try {
    server.listen(PORT, HOST, () => {
      listening = true;
      shared.state = 'running';
      shared.owner = { version: VERSION, instance: INSTANCE, since: started, stop };
      log('hush-tv ' + VERSION + ' started on ' + HOST + ':' + PORT + ', node ' + process.version + ', tizen ' + (typeof tizen !== 'undefined') + ', instance ' + INSTANCE);
      listenLan();
    });
  } catch (e) {
    server = null;
    idle('could not open port ' + PORT + ' (' + e.message + '); idle');
  }
}

function listenLan() {
  if (!LAN_PORT) return;
  lan = http.createServer(handler('the log port', lanRoute));
  track(lan);
  lan.on('clientError', (e, socket) => {
    try {
      socket.destroy();
    } catch (e2) {}
  });
  lan.on('error', (e) => {
    log('lan log port ' + LAN_PORT + ': ' + (e.code || e.message));
    lan = null;
  });
  try {
    lan.listen(LAN_PORT, LAN_HOST, () => log('read-only log on ' + LAN_HOST + ':' + LAN_PORT));
  } catch (e) {
    lan = null;
    log('lan log port ' + LAN_PORT + ': ' + e.message);
  }
}

function start() {
  guard.installGuards();
  shared.copies += 1;
  const copy = shared.copies;
  if (shared.state === 'tripped') return log('copy ' + copy + ' (' + VERSION + '): the kill switch tripped earlier (' + shared.reason + '); idle until the tv restarts');
  if (shared.state === 'running' && shared.owner) return log('copy ' + copy + ' (' + VERSION + '): ' + shared.owner.version + ' already runs in this process (instance ' + shared.owner.instance + '); this copy stays idle');
  if (shared.state === 'starting') return log('copy ' + copy + ' (' + VERSION + '): another copy is starting; this copy stays idle');
  shared.state = 'starting';
  probe((result, detail) => {
    if (result === 'free') return listen();
    if (result === 'ours') return idle('copy ' + copy + ' (' + VERSION + '): hush-tv ' + detail.version + ' already answers on port ' + PORT + '; this copy stays idle');
    idle('copy ' + copy + ' (' + VERSION + '): port ' + PORT + ' is busy with something else (' + detail + '); idle');
  });
}

try {
  start();
  module.exports = { log, health, stop };
} catch (e) {
  guard.noteError('start', e);
}
