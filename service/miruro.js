'use strict';

// the anime source ani-cli 5.2.4 uses: miruro.cx, read from its server-rendered pages the way ani-cli's
// miruro_search, miruro_episodes and miruro_media do. a javascript port of Hush's Miruro.swift.
// the pages are sveltekit, so the data sits in each page as javascript object literals

const net = require('./net');
const playlist = require('./playlist');

const BASE = 'https://miruro.cx';

// ---- regex helpers (Text in Miruro.swift)

function all(pattern, text) {
  const re = new RegExp(pattern, 'g');
  const out = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    out.push(m);
    if (m[0] === '') re.lastIndex++;
  }
  return out;
}

function first(pattern, text) {
  return new RegExp(pattern).exec(text);
}

// group 1 of the last match, like sed's greedy s/.*name:"\(…\)".*/\1/
function last(pattern, text) {
  const found = all(pattern, text);
  return found.length ? found[found.length - 1][1] : null;
}

function unescape(raw) {
  if (raw.indexOf('\\') < 0) return raw;
  return raw.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (m, e) => {
    if (e[0] === 'u' || e[0] === 'x') return e.length > 1 ? String.fromCharCode(parseInt(e.slice(1), 16)) : e;
    return { n: '\n', t: '\t', r: '\r' }[e] || e;
  });
}

// a string field's value, null when it's null, missing or a hoisted variable
function jsField(name, text) {
  const m = first('(?:^|[,{])' + name + ':"((?:[^"\\\\]|\\\\.)*)"', text);
  return m ? unescape(m[1]) : null;
}

function jsNumber(name, text) {
  const m = first('(?:^|[,{])' + name + ':(-?[0-9]+)', text);
  return m ? parseInt(m[1], 10) : null;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---- search (miruro_search)

function searchResults(page) {
  const line = page.split('\n').find((l) => l.indexOf('items:[') >= 0);
  if (!line) return [];
  let body = line.slice(line.indexOf('items:[') + 7);
  const end = body.indexOf('],entityItems:');
  if (end >= 0) body = body.slice(0, end);
  const shows = [];
  body.split('},{id:"').forEach((chunk, i) => {
    const item = i === 0 ? (chunk.indexOf('{id:"') === 0 ? chunk.slice(5) : '') : chunk;
    const quote = item.indexOf('"');
    if (quote <= 0) return;
    const id = item.slice(0, quote);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return;
    const show = parseShow(id, item);
    if (show) shows.push(show);
  });
  return shows;
}

function parseShow(id, item) {
  // external_ids:{…},title:{…},format: — the title object holds english, romaji, native
  const titleStart = item.indexOf('},title:{');
  if (titleStart < 0) return null;
  const ids = item.slice(0, titleStart);
  const rest = item.slice(titleStart + 9);
  const formatAt = rest.indexOf('},format:');
  const titleBody = formatAt >= 0 ? rest.slice(0, formatAt) : rest;
  const english = jsField('english', titleBody);
  const romaji = jsField('romaji', titleBody);
  const title = [english, romaji].filter((t) => t)[0];
  if (!title) return null;
  const anilist = first('anilist:\\["([^"]+)"\\]', ids);
  const mal = first('mal:\\["([^"]+)"\\]', ids);
  const show = {
    id,
    title,
    romaji,
    anilist: anilist ? anilist[1] : null,
    mal: mal ? mal[1] : null,
    format: jsField('format', rest),
    status: jsField('status', rest),
    cover: jsField('cover_url', rest),
    color: jsField('cover_color', rest),
    banner: jsField('banner_url', rest),
    summary: jsField('description', rest),
    year: jsNumber('season_year', rest),
    score: jsNumber('average_score', rest),
    episodes: jsNumber('episode_count', rest),
    sub: null,
    dub: null,
  };
  const counts = first('episode_counts:\\{([^}]*)\\}', rest);
  if (counts) {
    show.sub = jsNumber('sub', counts[1]);
    show.dub = jsNumber('dub', counts[1]);
    if (show.episodes === null) show.episodes = jsNumber('raw', counts[1]);
  }
  return show;
}

// ---- episodes (miruro_episodes)

// every episode number on a watch page, numerically sorted and unique (sort -nu), with titles where the page has them
function episodes(page) {
  const numbers = [];
  const seen = {};
  all('[,{;]number:([0-9]+(?:[.][0-9]+)?)|[.]number=([0-9]+(?:[.][0-9]+)?)', page).forEach((m) => {
    const number = m[1] || m[2];
    const value = parseFloat(number);
    if (seen[value]) return;
    seen[value] = true;
    numbers.push({ number, value });
  });
  const titles = {};
  const titled = '[,{;.]number[:=]([0-9]+(?:[.][0-9]+)?)(?:,|;[A-Za-z_$][\\w$]*\\.)title[:=]"((?:[^"\\\\]|\\\\.)*)"';
  all(titled, page).forEach((m) => {
    if (titles[m[1]] !== undefined) return;
    const title = unescape(m[2]);
    if (title) titles[m[1]] = title;
  });
  return numbers.sort((a, b) => a.value - b.value).map((n) => ({ number: n.number, title: titles[n.number] || null }));
}

// ---- sources (miruro_media)

// tracks to try, in order. burned-in subs first (the tv draws soft subs unreliably), soft subs as the fallback
function tracksFor(mode) {
  return mode === 'dub' ? ['dub'] : ['sub', 'ssub'];
}

function servers(page, kind) {
  const line = page.split('\n').find((l) => l.indexOf('tracks:[') >= 0);
  if (!line) return [];
  const firstAt = line.indexOf('tracks:[');
  const lastAt = line.lastIndexOf('tracks:[');
  // the function prologue before the tracks assigns hoisted values, like c[0]={language:"en",…}
  const hoisted = line.slice(0, firstAt);
  let tracks = line.slice(lastAt + 8);
  const end = tracks.indexOf('],config:');
  if (end >= 0) tracks = tracks.slice(0, end);
  const chunk = tracks.split('{track:"').slice(1).find((c) => c.indexOf(kind + '"') === 0);
  if (!chunk) return [];
  const out = [];
  chunk
    .split('{provider:"')
    .slice(1)
    .forEach((providerChunk) => {
      const provider = providerChunk.slice(0, providerChunk.indexOf('"'));
      const subtitle = englishSubtitle(providerChunk, hoisted);
      providerChunk
        .split('{server:"')
        .slice(1)
        .forEach((serverChunk) => {
          const name = serverChunk.slice(0, serverChunk.indexOf('"'));
          if (!name) return;
          const referer = last('Referer:"([^"]*)"', serverChunk);
          let origin = last('Origin:"([^"]*)"', serverChunk);
          if (!origin && referer) {
            const m = first('^(https?://[^/]+)', referer);
            origin = m ? m[1] : null;
          }
          const streams = [];
          const list = first('streams:\\[([^\\]]*)\\]', serverChunk);
          if (list) {
            list[1].split('},{url:"').forEach((stream, i) => {
              const object = i === 0 ? stream : '{url:"' + stream;
              if (object.indexOf('{url:"') !== 0) return;
              const url = last('url:"([^"]+)"', object);
              if (!url) return;
              const format = last('format:"([^"]+)"', object);
              streams.push({ url: unescape(url), hls: !!format && format.indexOf('hls') >= 0, quality: last('quality:"([^"]+)"', object) });
            });
          }
          out.push({ track: kind, provider, name, referer: referer || null, origin: origin || null, subtitle, streams });
        });
    });
  return out;
}

// ani-cli's pick: among the english entries, the last one marked default:true, else the first.
// the list can be inline or a hoisted variable (subtitles:c, then c[0]={…} in the prologue)
function englishSubtitle(provider, hoisted) {
  const english = 'language:"en(-[^"]+|g)?"|language:"[Ee]nglish"|label:"[Ee]nglish"';
  const objects = provider.split(/\} *, *\{/);
  const inline = pick(objects.filter((o) => first(english, o)));
  if (inline) return inline;
  const variable = first('subtitles:([a-z])[,}]', provider);
  if (!variable) return null;
  const entries = all(escapeRegex(variable[1]) + '\\[[0-9]*\\]=\\{language:"en[^;]*', hoisted).map((m) => m[0]);
  return pick(entries);
}

function pick(entries) {
  if (!entries.length) return null;
  const defaults = entries.filter((e) => first('[,{]default:true[,}]', e));
  const chosen = defaults.length ? defaults[defaults.length - 1] : entries[0];
  const file = last('file:"([^"]*)"', chosen);
  return file ? unescape(file) : null;
}

// ---- the client

function headersFor(referer, origin) {
  const h = {};
  if (referer) h.Referer = referer;
  if (origin) h.Origin = origin;
  return h;
}

// ani-cli's miruro_curl: its user agent, 10 s, redirects followed, a cloudflare page is an error, anything but 2xx is an error
function fetchPage(url, headers, timeout) {
  return net.fetchText(url, { headers: headers || {}, timeout: timeout || 10000 }).then((r) => {
    if (r.body.length < 200000 && /<title>Just a moment/i.test(r.text.slice(0, 4096))) throw new Error('miruro is behind a Cloudflare check right now');
    if (r.status < 200 || r.status >= 300) throw new Error('miruro answered HTTP ' + r.status);
    return r;
  });
}

function search(query) {
  return fetchPage(BASE + '/search?q=' + encodeURIComponent(query)).then((r) => searchResults(r.text));
}

function watchPage(id, episode) {
  return fetchPage(BASE + '/watch/' + encodeURIComponent(id) + '/x?ep=' + encodeURIComponent(episode)).then((r) => r.text);
}

// the servers for one track that answer, best first: every hls playlist is fetched (a dead server drops out),
// ranked by the tallest variant with a stable sort; when the best has no subtitle file, one of the same height that has one goes first
function sources(page, track) {
  const candidates = [];
  servers(page, track).forEach((server) => server.streams.forEach((stream) => candidates.push({ server, stream })));
  return Promise.all(
    candidates.map((c, i) => {
      const source = {
        track: c.server.track,
        provider: c.server.provider,
        server: c.server.name,
        url: c.stream.url,
        hls: c.stream.hls,
        referer: c.server.referer,
        origin: c.server.origin,
        subtitle: c.server.subtitle,
        height: null,
        codecs: null,
        order: i,
      };
      if (!c.stream.hls) {
        source.height = c.stream.quality ? parseInt(c.stream.quality, 10) || null : null;
        return Promise.resolve(source);
      }
      return fetchPage(c.stream.url, headersFor(c.server.referer, c.server.origin))
        .then((r) => {
          const found = playlist.variants(r.text, r.url);
          if (!found) return null;
          source.height = found[0].height;
          source.codecs = found[0].codecs;
          return source;
        })
        .catch(() => null);
    })
  ).then((checked) => {
    const ranked = checked.filter((s) => s).sort((a, b) => (b.height || 0) - (a.height || 0) || a.order - b.order);
    if (ranked.length && !ranked[0].subtitle) {
      const i = ranked.findIndex((s) => s.height === ranked[0].height && s.subtitle);
      if (i > 0) ranked.unshift(ranked.splice(i, 1)[0]);
    }
    return ranked;
  });
}

// one episode, ready to play: the watch page, then the tracks for the mode in order (dub falls back to sub)
function resolveEpisode(id, episode, mode) {
  return watchPage(id, episode).then((page) => {
    const list = episodes(page);
    const index = list.findIndex((e) => parseFloat(e.number) === parseFloat(episode));
    const modes = mode === 'dub' ? ['dub', 'sub'] : ['sub'];
    const attempt = (mi, ti) => {
      if (mi >= modes.length) return Promise.resolve({ playing: mode, found: [] });
      const tracks = tracksFor(modes[mi]);
      if (ti >= tracks.length) return attempt(mi + 1, 0);
      return sources(page, tracks[ti]).then((found) => (found.length ? { playing: modes[mi], found } : attempt(mi, ti + 1)));
    };
    return attempt(0, 0).then((result) => ({
      id,
      episode,
      title: index >= 0 ? list[index].title : null,
      mode: result.playing,
      requested: mode,
      previous: index > 0 ? list[index - 1].number : null,
      next: index >= 0 && index + 1 < list.length ? list[index + 1].number : null,
      sources: result.found,
    }));
  });
}

module.exports = { BASE, searchResults, episodes, servers, sources, search, watchPage, resolveEpisode, headersFor, unescape };
