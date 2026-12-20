// the service in tizenbrew's sandbox under one node binary, without a browser: health, search, one
// episode, the rewritten playlist and one segment through the proxy. TV_NODE picks the node
// (tizen 6.0: 12, tizen 6.5: 12.16, tizen 7: 14, tizen 8 and 9: 18.18.2)
import { spawn } from 'node:child_process';
import { connect } from 'node:net';

const NODE = process.env.TV_NODE || 'node';
const QUERY = process.env.QUERY || 'frieren';
const SVC = 'http://127.0.0.1:8797';
const child = spawn(NODE, [new URL('./tizenbrew-sandbox.cjs', import.meta.url).pathname], { stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
child.stdout.on('data', (d) => (output += d));
child.stderr.on('data', (d) => (output += d));
const get = async (path) => {
  const r = await fetch(path.startsWith('http') ? path : SVC + path);
  return { status: r.status, type: r.headers.get('content-type'), cors: r.headers.get('access-control-allow-origin'), body: Buffer.from(await r.arrayBuffer()) };
};
const check = (name, ok, detail) => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
  if (!ok) process.exitCode = 1;
};
try {
  let health;
  for (let i = 0; i < 40 && !health; i++) {
    try { health = JSON.parse((await get('/health')).body); } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  check('health', !!health, health && `node ${health.node}, storage writable ${health.storage.writable}`);
  const search = await get('/api/anime/search?q=' + encodeURIComponent(QUERY));
  const shows = JSON.parse(search.body);
  check('search', search.status === 200 && shows.length > 0 && search.cors === '*', `${shows.length} shows, first "${shows[0] && shows[0].title}"`);
  const eps = JSON.parse((await get('/api/anime/episodes/' + shows[0].id)).body);
  check('episodes', eps.length > 0, `${eps.length} episodes`);
  const play = await get(`/api/anime/play/${shows[0].id}/1?mode=sub`);
  const p = JSON.parse(play.body);
  check('play', play.status === 200 && p.streams.length > 0, p.streams ? p.streams.map((s) => `${s.provider}/${s.server} ${s.height}p`).join(', ') : play.body.toString());
  let list = await get(p.streams[0].url);
  let text = list.body.toString();
  check('playlist through proxy', list.status === 200 && text.startsWith('#EXTM3U') && !/https?:\/\//.test(text.replace(/#.*$/gm, '')), `${list.type}, ${text.split('\n').length} lines`);
  if (text.includes('#EXT-X-STREAM-INF')) {
    const child = text.split('\n').find((l) => l && !l.startsWith('#'));
    list = await get(child);
    text = list.body.toString();
  }
  const seg = text.split('\n').find((l) => l && !l.startsWith('#'));
  const segment = await get(seg);
  check('segment through proxy', segment.status === 200 && segment.body.length > 1000 && (segment.body[0] === 0x47 || segment.body.slice(4, 8).toString() === 'ftyp' || segment.body.slice(4, 8).toString() === 'moof' || segment.body.slice(4, 8).toString() === 'styp'), `${segment.type}, ${segment.body.length} bytes, first byte 0x${segment.body[0].toString(16)}`);
  const forged = await get(seg.replace(/\/p\/[0-9a-f]{24}\//, '/p/000000000000000000000000/'));
  check('forged link refused', forged.status === 403);
  // what a player and a flaky network do: segments dropped after the first bytes, broken paths, garbage
  for (let i = 0; i < 5; i++) {
    const ctrl = new AbortController();
    try {
      const r = await fetch(SVC + seg, { signal: ctrl.signal });
      const reader = r.body.getReader();
      await reader.read();
      ctrl.abort();
    } catch {}
  }
  const broken = await get('/api/anime/%E0%A4%A/x');
  await new Promise((resolve) => {
    const socket = connect(8797, '127.0.0.1', () => socket.end('GARBAGE \\ HTTP/9\r\n\r\n'));
    socket.on('error', resolve);
    socket.on('close', resolve);
  });
  await new Promise((r) => setTimeout(r, 500));
  const after = JSON.parse((await get('/health')).body);
  check('aborted segments, a broken path and garbage: still serving', after.ok && child.exitCode === null, `broken path HTTP ${broken.status}, uptime ${after.uptime} s`);
} catch (e) {
  check('run', false, e.stack);
} finally {
  child.kill();
  if (process.exitCode) console.log(output);
}
