// hush-tv service, built from github.com/notalim/hush-tv (GPL-3.0). see service/ for the source
"use strict";
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};

// service/guard.js
var require_guard = __commonJS({
  "service/guard.js"(exports2, module2) {
    "use strict";
    var SOURCE = "hush-tv/dist/service.js";
    var KEY2 = typeof Symbol === "function" && Symbol.for ? /* @__PURE__ */ Symbol.for("hush-tv.service") : "__hushTvService";
    var LIMIT = 3;
    var WINDOW = 6e4;
    function shared2() {
      let s = process[KEY2];
      if (!s) {
        s = { state: "new", lines: [], errors: [], guarded: false, owner: null, copies: 0 };
        try {
          Object.defineProperty(process, KEY2, { value: s, configurable: true });
        } catch (e) {
          process[KEY2] = s;
        }
      }
      return s;
    }
    function log2(message) {
      try {
        const line = (/* @__PURE__ */ new Date()).toTimeString().slice(0, 8) + " " + message;
        const lines2 = shared2().lines;
        lines2.push(line);
        if (lines2.length > 400) lines2.shift();
        console.log("[hush-tv] " + line);
      } catch (e) {
      }
    }
    function describe(error) {
      try {
        if (error && error.stack) return String(error.stack).split("\n").slice(0, 3).join(" | ");
        if (error && error.message) return String(error.message);
        return String(error);
      } catch (e) {
        return "unprintable error";
      }
    }
    function ours(error) {
      try {
        return !!(error && error.stack && String(error.stack).indexOf(SOURCE) >= 0);
      } catch (e) {
        return false;
      }
    }
    function noteError(where, error) {
      try {
        const s = shared2();
        log2("error in " + where + ": " + describe(error));
        if (s.state !== "running") return;
        const now = Date.now();
        s.errors = s.errors.filter((t) => now - t < WINDOW);
        s.errors.push(now);
        if (s.errors.length >= LIMIT) trip(s.errors.length + " errors within " + WINDOW / 1e3 + " s");
      } catch (e) {
      }
    }
    function trip(reason) {
      const s = shared2();
      if (s.state === "tripped") return;
      s.state = "tripped";
      s.reason = reason;
      log2("kill switch: " + reason + ". closing ports; idle until the tv restarts");
      try {
        if (s.owner && s.owner.stop) s.owner.stop();
      } catch (e) {
        log2("stopping failed: " + describe(e));
      }
    }
    function installGuards() {
      const s = shared2();
      if (s.guarded) return;
      s.guarded = true;
      const handle = (kind, error) => {
        try {
          if (ours(error)) noteError("this service (" + kind + ")", error);
          else log2(kind + " outside this service's code, process kept running: " + describe(error));
        } catch (e) {
        }
      };
      try {
        process.on("uncaughtException", function hushTvUncaughtException(error) {
          handle("uncaught exception", error);
        });
        process.on("unhandledRejection", function hushTvUnhandledRejection(reason) {
          handle("unhandled rejection", reason);
        });
      } catch (e) {
        log2("could not add process error handlers: " + describe(e));
      }
    }
    function safe(where, fn) {
      return function() {
        try {
          return fn.apply(this, arguments);
        } catch (e) {
          noteError(where, e);
        }
      };
    }
    module2.exports = { SOURCE, LIMIT, WINDOW, shared: shared2, log: log2, describe, ours, noteError, trip, installGuards, safe };
  }
});

// service/net.js
var require_net = __commonJS({
  "service/net.js"(exports2, module2) {
    "use strict";
    var http2 = require("http");
    var https = require("https");
    var zlib = require("zlib");
    var { URL: URL2 } = require("url");
    var AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    var keepAlive = {
      http: new http2.Agent({ keepAlive: true, maxSockets: 8 }),
      https: new https.Agent({ keepAlive: true, maxSockets: 8 })
    };
    function open(url, options) {
      options = options || {};
      const redirects = options.redirects === void 0 ? 5 : options.redirects;
      return new Promise((resolve, reject) => {
        let target;
        try {
          target = new URL2(url);
        } catch (e) {
          return reject(new Error("bad url " + url));
        }
        const lib = target.protocol === "https:" ? https : http2;
        const headers = Object.assign({ "User-Agent": AGENT, Accept: "*/*" }, options.headers || {});
        let req;
        try {
          req = lib.request(
            {
              protocol: target.protocol,
              hostname: target.hostname,
              port: target.port || void 0,
              path: target.pathname + target.search,
              method: options.method || "GET",
              headers,
              agent: target.protocol === "https:" ? keepAlive.https : keepAlive.http
            },
            (res) => {
              res.on("error", () => {
              });
              const location = res.headers.location;
              if (res.statusCode >= 300 && res.statusCode < 400 && location && redirects > 0) {
                res.resume();
                let next;
                try {
                  next = new URL2(location, target).toString();
                } catch (e) {
                  reject(new Error("bad redirect from " + target.hostname));
                  return;
                }
                resolve(open(next, Object.assign({}, options, { redirects: redirects - 1 })));
                return;
              }
              res.finalUrl = target.toString();
              resolve(res);
            }
          );
        } catch (e) {
          reject(new Error("request to " + target.hostname + " refused: " + e.message));
          return;
        }
        req.setTimeout(options.timeout || 15e3, () => req.destroy(new Error("timeout " + target.hostname)));
        req.on("error", reject);
        req.end();
      });
    }
    function readAll(res, limit) {
      limit = limit || 16 * 1024 * 1024;
      return new Promise((resolve, reject) => {
        let stream = res;
        const encoding = (res.headers["content-encoding"] || "").toLowerCase();
        if (encoding === "gzip") stream = res.pipe(zlib.createGunzip());
        else if (encoding === "deflate") stream = res.pipe(zlib.createInflate());
        else if (encoding === "br" && zlib.createBrotliDecompress) stream = res.pipe(zlib.createBrotliDecompress());
        const chunks = [];
        let size = 0;
        stream.on("data", (chunk) => {
          size += chunk.length;
          if (size > limit) {
            res.destroy();
            reject(new Error("body over " + limit + " bytes"));
            return;
          }
          chunks.push(chunk);
        });
        stream.on("end", () => resolve(Buffer.concat(chunks)));
        stream.on("error", reject);
        res.on("error", reject);
      });
    }
    function fetchBuffer(url, options) {
      options = options || {};
      const headers = Object.assign({ "Accept-Encoding": "gzip, deflate" }, options.headers || {});
      return open(url, Object.assign({}, options, { headers })).then(
        (res) => readAll(res).then((body) => ({ status: res.statusCode, headers: res.headers, url: res.finalUrl, body }))
      );
    }
    function fetchText(url, options) {
      return fetchBuffer(url, options).then((r) => Object.assign(r, { text: r.body.toString("utf8") }));
    }
    function close() {
      keepAlive.http.destroy();
      keepAlive.https.destroy();
    }
    module2.exports = { AGENT, open, readAll, fetchBuffer, fetchText, close };
  }
});

// service/playlist.js
var require_playlist = __commonJS({
  "service/playlist.js"(exports2, module2) {
    "use strict";
    var { URL: URL2 } = require("url");
    var CONTENT_TYPES = {
      m3u8: "application/vnd.apple.mpegurl",
      ts: "video/mp2t",
      m4s: "video/mp4",
      aac: "audio/aac",
      key: "application/octet-stream",
      bin: "application/octet-stream",
      vtt: "text/vtt; charset=utf-8",
      mp4: "video/mp4"
    };
    function resolve(uri, base) {
      uri = uri.trim();
      if (/^https?:\/\//.test(uri)) return uri;
      try {
        return new URL2(uri, base).toString();
      } catch (e) {
        return uri;
      }
    }
    function attribute(name, line) {
      const re = new RegExp("[:,]" + name + '=("([^"]*)"|[^,]*)');
      const m = re.exec(line);
      if (!m) return null;
      return m[2] !== void 0 ? m[2] : m[1];
    }
    function segmentKind(url, fmp4) {
      let path2;
      try {
        path2 = new URL2(url).pathname.toLowerCase();
      } catch (e) {
        path2 = url.toLowerCase();
      }
      const dot = path2.lastIndexOf(".");
      const ext = dot >= 0 ? path2.slice(dot + 1) : "";
      if (ext === "m3u8") return "m3u8";
      if (ext === "aac") return "aac";
      if (["mp4", "m4s", "m4a", "m4v", "cmfv", "cmfa"].indexOf(ext) >= 0) return "m4s";
      if (ext === "vtt" || ext === "webvtt") return "vtt";
      return fmp4 ? "m4s" : "ts";
    }
    function variants(text, url) {
      if (text.indexOf("#EXTM3U") < 0) return null;
      const lines2 = text.replace(/\r/g, "").split("\n");
      const found = [];
      for (let i = 0; i < lines2.length; i++) {
        if (lines2[i].indexOf("#EXT-X-STREAM-INF:") !== 0) continue;
        const next = (lines2[i + 1] || "").trim();
        if (!next || next[0] === "#") continue;
        const res = attribute("RESOLUTION", lines2[i]);
        const height = res ? parseInt(res.split("x")[1], 10) || null : null;
        found.push({ height, codecs: attribute("CODECS", lines2[i]), url: resolve(next, url), order: found.length });
      }
      if (found.length === 0) return [{ height: null, codecs: null, url, order: 0 }];
      return found.sort((a, b) => (b.height || 0) - (a.height || 0) || a.order - b.order);
    }
    function rewrite(text, base, link2) {
      const isMaster = text.indexOf("#EXT-X-STREAM-INF") >= 0;
      const fmp4 = text.indexOf("#EXT-X-MAP") >= 0;
      return text.replace(/\r/g, "").split("\n").map((raw) => {
        const line = raw.trim();
        if (!line) return line;
        if (line[0] === "#") return rewriteTag(line, base, fmp4, link2);
        const url = resolve(line, base);
        if (url.indexOf("http") !== 0) return line;
        return link2(url, isMaster ? "m3u8" : segmentKind(url, fmp4));
      }).join("\n");
    }
    function rewriteTag(line, base, fmp4, link2) {
      const start2 = line.indexOf('URI="');
      if (start2 < 0) return line;
      const end = line.indexOf('"', start2 + 5);
      if (end < 0) return line;
      const url = resolve(line.slice(start2 + 5, end), base);
      if (url.indexOf("http") !== 0) return line;
      const tag = line.slice(0, line.indexOf(":"));
      let kind = "bin";
      if (["#EXT-X-MEDIA", "#EXT-X-I-FRAME-STREAM-INF", "#EXT-X-RENDITION-REPORT"].indexOf(tag) >= 0) kind = "m3u8";
      else if (tag === "#EXT-X-KEY" || tag === "#EXT-X-SESSION-KEY") kind = "key";
      else if (tag === "#EXT-X-MAP") kind = "m4s";
      else if (tag === "#EXT-X-PART" || tag === "#EXT-X-PRELOAD-HINT") kind = segmentKind(url, fmp4);
      return line.slice(0, start2 + 5) + link2(url, kind) + line.slice(end);
    }
    function transportStreamOffset(bytes) {
      const packet = 188;
      if (bytes.length <= packet * 4) return 0;
      if (bytes[0] === 71) return 0;
      if (bytes[0] === 255 && (bytes[1] & 240) === 240) return 0;
      if (bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) return 0;
      const box = bytes.slice(4, 8).toString("latin1");
      if (["ftyp", "styp", "moof", "sidx", "moov"].indexOf(box) >= 0) return 0;
      const last = bytes.length - packet * 3;
      for (let i = 0; i < last; i++) {
        if (bytes[i] === 71 && bytes[i + packet] === 71 && bytes[i + packet * 2] === 71) {
          if (i + packet * 3 < bytes.length && bytes[i + packet * 3] !== 71) continue;
          return i;
        }
      }
      return 0;
    }
    function webVTT(text) {
      text = text.replace(/\r\n/g, "\n");
      if (text.charCodeAt(0) === 65279) text = text.slice(1);
      if (text.indexOf("WEBVTT") === 0) return text;
      return "WEBVTT\n\n" + text.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
    }
    module2.exports = { CONTENT_TYPES, resolve, attribute, segmentKind, variants, rewrite, transportStreamOffset, webVTT };
  }
});

// service/miruro.js
var require_miruro = __commonJS({
  "service/miruro.js"(exports2, module2) {
    "use strict";
    var net2 = require_net();
    var playlist2 = require_playlist();
    var BASE = "https://miruro.cx";
    function all(pattern, text) {
      const re = new RegExp(pattern, "g");
      const out = [];
      let m;
      while ((m = re.exec(text)) !== null) {
        out.push(m);
        if (m[0] === "") re.lastIndex++;
      }
      return out;
    }
    function first(pattern, text) {
      return new RegExp(pattern).exec(text);
    }
    function last(pattern, text) {
      const found = all(pattern, text);
      return found.length ? found[found.length - 1][1] : null;
    }
    function unescape(raw) {
      if (raw.indexOf("\\") < 0) return raw;
      return raw.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (m, e) => {
        if (e[0] === "u" || e[0] === "x") return e.length > 1 ? String.fromCharCode(parseInt(e.slice(1), 16)) : e;
        return { n: "\n", t: "	", r: "\r" }[e] || e;
      });
    }
    function jsField(name, text) {
      const m = first("(?:^|[,{])" + name + ':"((?:[^"\\\\]|\\\\.)*)"', text);
      return m ? unescape(m[1]) : null;
    }
    function jsNumber(name, text) {
      const m = first("(?:^|[,{])" + name + ":(-?[0-9]+)", text);
      return m ? parseInt(m[1], 10) : null;
    }
    function escapeRegex(s) {
      return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    function searchResults(page) {
      const line = page.split("\n").find((l) => l.indexOf("items:[") >= 0);
      if (!line) return [];
      let body = line.slice(line.indexOf("items:[") + 7);
      const end = body.indexOf("],entityItems:");
      if (end >= 0) body = body.slice(0, end);
      const shows = [];
      body.split('},{id:"').forEach((chunk, i) => {
        const item = i === 0 ? chunk.indexOf('{id:"') === 0 ? chunk.slice(5) : "" : chunk;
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
      const titleStart = item.indexOf("},title:{");
      if (titleStart < 0) return null;
      const ids = item.slice(0, titleStart);
      const rest = item.slice(titleStart + 9);
      const formatAt = rest.indexOf("},format:");
      const titleBody = formatAt >= 0 ? rest.slice(0, formatAt) : rest;
      const english = jsField("english", titleBody);
      const romaji = jsField("romaji", titleBody);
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
        format: jsField("format", rest),
        status: jsField("status", rest),
        cover: jsField("cover_url", rest),
        color: jsField("cover_color", rest),
        banner: jsField("banner_url", rest),
        summary: jsField("description", rest),
        year: jsNumber("season_year", rest),
        score: jsNumber("average_score", rest),
        episodes: jsNumber("episode_count", rest),
        sub: null,
        dub: null
      };
      const counts = first("episode_counts:\\{([^}]*)\\}", rest);
      if (counts) {
        show.sub = jsNumber("sub", counts[1]);
        show.dub = jsNumber("dub", counts[1]);
        if (show.episodes === null) show.episodes = jsNumber("raw", counts[1]);
      }
      return show;
    }
    function episodes(page) {
      const numbers = [];
      const seen = {};
      all("[,{;]number:([0-9]+(?:[.][0-9]+)?)|[.]number=([0-9]+(?:[.][0-9]+)?)", page).forEach((m) => {
        const number = m[1] || m[2];
        const value = parseFloat(number);
        if (seen[value]) return;
        seen[value] = true;
        numbers.push({ number, value });
      });
      const titles = {};
      const titled = '[,{;.]number[:=]([0-9]+(?:[.][0-9]+)?)(?:,|;[A-Za-z_$][\\w$]*\\.)title[:=]"((?:[^"\\\\]|\\\\.)*)"';
      all(titled, page).forEach((m) => {
        if (titles[m[1]] !== void 0) return;
        const title = unescape(m[2]);
        if (title) titles[m[1]] = title;
      });
      return numbers.sort((a, b) => a.value - b.value).map((n) => ({ number: n.number, title: titles[n.number] || null }));
    }
    function tracksFor(mode) {
      return mode === "dub" ? ["dub"] : ["sub", "ssub"];
    }
    function servers(page, kind) {
      const line = page.split("\n").find((l) => l.indexOf("tracks:[") >= 0);
      if (!line) return [];
      const firstAt = line.indexOf("tracks:[");
      const lastAt = line.lastIndexOf("tracks:[");
      const hoisted = line.slice(0, firstAt);
      let tracks = line.slice(lastAt + 8);
      const end = tracks.indexOf("],config:");
      if (end >= 0) tracks = tracks.slice(0, end);
      const chunk = tracks.split('{track:"').slice(1).find((c) => c.indexOf(kind + '"') === 0);
      if (!chunk) return [];
      const out = [];
      chunk.split('{provider:"').slice(1).forEach((providerChunk) => {
        const provider = providerChunk.slice(0, providerChunk.indexOf('"'));
        const subtitle = englishSubtitle(providerChunk, hoisted);
        providerChunk.split('{server:"').slice(1).forEach((serverChunk) => {
          const name = serverChunk.slice(0, serverChunk.indexOf('"'));
          if (!name) return;
          const referer = last('Referer:"([^"]*)"', serverChunk);
          let origin = last('Origin:"([^"]*)"', serverChunk);
          if (!origin && referer) {
            const m = first("^(https?://[^/]+)", referer);
            origin = m ? m[1] : null;
          }
          const streams = [];
          const list = first("streams:\\[([^\\]]*)\\]", serverChunk);
          if (list) {
            list[1].split('},{url:"').forEach((stream, i) => {
              const object = i === 0 ? stream : '{url:"' + stream;
              if (object.indexOf('{url:"') !== 0) return;
              const url = last('url:"([^"]+)"', object);
              if (!url) return;
              const format = last('format:"([^"]+)"', object);
              streams.push({ url: unescape(url), hls: !!format && format.indexOf("hls") >= 0, quality: last('quality:"([^"]+)"', object) });
            });
          }
          out.push({ track: kind, provider, name, referer: referer || null, origin: origin || null, subtitle, streams });
        });
      });
      return out;
    }
    function englishSubtitle(provider, hoisted) {
      const english = 'language:"en(-[^"]+|g)?"|language:"[Ee]nglish"|label:"[Ee]nglish"';
      const objects = provider.split(/\} *, *\{/);
      const inline = pick(objects.filter((o) => first(english, o)));
      if (inline) return inline;
      const variable = first("subtitles:([a-z])[,}]", provider);
      if (!variable) return null;
      const entries = all(escapeRegex(variable[1]) + '\\[[0-9]*\\]=\\{language:"en[^;]*', hoisted).map((m) => m[0]);
      return pick(entries);
    }
    function pick(entries) {
      if (!entries.length) return null;
      const defaults = entries.filter((e) => first("[,{]default:true[,}]", e));
      const chosen = defaults.length ? defaults[defaults.length - 1] : entries[0];
      const file = last('file:"([^"]*)"', chosen);
      return file ? unescape(file) : null;
    }
    function headersFor(referer, origin) {
      const h = {};
      if (referer) h.Referer = referer;
      if (origin) h.Origin = origin;
      return h;
    }
    function fetchPage(url, headers, timeout) {
      return net2.fetchText(url, { headers: headers || {}, timeout: timeout || 1e4 }).then((r) => {
        if (r.body.length < 2e5 && /<title>Just a moment/i.test(r.text.slice(0, 4096))) throw new Error("miruro is behind a Cloudflare check right now");
        if (r.status < 200 || r.status >= 300) throw new Error("miruro answered HTTP " + r.status);
        return r;
      });
    }
    function search(query) {
      return fetchPage(BASE + "/search?q=" + encodeURIComponent(query)).then((r) => searchResults(r.text));
    }
    function watchPage(id, episode) {
      return fetchPage(BASE + "/watch/" + encodeURIComponent(id) + "/x?ep=" + encodeURIComponent(episode)).then((r) => r.text);
    }
    function sources(page, track2) {
      const candidates = [];
      servers(page, track2).forEach((server2) => server2.streams.forEach((stream) => candidates.push({ server: server2, stream })));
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
            order: i
          };
          if (!c.stream.hls) {
            source.height = c.stream.quality ? parseInt(c.stream.quality, 10) || null : null;
            return Promise.resolve(source);
          }
          return fetchPage(c.stream.url, headersFor(c.server.referer, c.server.origin)).then((r) => {
            const found = playlist2.variants(r.text, r.url);
            if (!found) return null;
            source.height = found[0].height;
            source.codecs = found[0].codecs;
            return source;
          }).catch(() => null);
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
    function resolveEpisode(id, episode, mode) {
      return watchPage(id, episode).then((page) => {
        const list = episodes(page);
        const index = list.findIndex((e) => parseFloat(e.number) === parseFloat(episode));
        const modes = mode === "dub" ? ["dub", "sub"] : ["sub"];
        const attempt = (mi, ti) => {
          if (mi >= modes.length) return Promise.resolve({ playing: mode, found: [] });
          const tracks = tracksFor(modes[mi]);
          if (ti >= tracks.length) return attempt(mi + 1, 0);
          return sources(page, tracks[ti]).then((found) => found.length ? { playing: modes[mi], found } : attempt(mi, ti + 1));
        };
        return attempt(0, 0).then((result) => ({
          id,
          episode,
          title: index >= 0 ? list[index].title : null,
          mode: result.playing,
          requested: mode,
          previous: index > 0 ? list[index - 1].number : null,
          next: index >= 0 && index + 1 < list.length ? list[index + 1].number : null,
          sources: result.found
        }));
      });
    }
    module2.exports = { BASE, searchResults, episodes, servers, sources, search, watchPage, resolveEpisode, headersFor, unescape };
  }
});

// service/index.js
var http = require("http");
var crypto = require("crypto");
var fs = require("fs");
var os = require("os");
var path = require("path");
var { URL } = require("url");
var guard = require_guard();
var net = require_net();
var playlist = require_playlist();
var miruro = require_miruro();
var VERSION = true ? "0.1.2" : "dev";
var PORT = Number(process.env.HUSH_TV_PORT) || 8797;
var HOST = process.env.HUSH_TV_HOST || "127.0.0.1";
var LAN_PORT = process.env.HUSH_TV_LAN_PORT === void 0 ? 8798 : Number(process.env.HUSH_TV_LAN_PORT);
var LAN_HOST = process.env.HUSH_TV_LAN_HOST || "0.0.0.0";
var DATA_DIR = process.env.HUSH_TV_DATA || (typeof tizen !== "undefined" ? "/home/owner/share/hush-tv" : path.join(os.tmpdir(), "hush-tv"));
var KEY = crypto.randomBytes(32);
var INSTANCE = crypto.randomBytes(4).toString("hex");
var started = Date.now();
var log = guard.log;
var shared = guard.shared();
var lines = shared.lines;
function b64url(text) {
  return Buffer.from(text, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64url(blob) {
  return Buffer.from(blob.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}
function sign(blob) {
  return crypto.createHmac("sha256", KEY).update(blob).digest("hex").slice(0, 24);
}
function link(url, kind, referer, origin) {
  const blob = b64url([url, referer || "", origin || ""].join("\n"));
  return "/api/anime/p/" + sign(blob) + "/" + blob + "." + kind;
}
function send(res, status, body, type, extra) {
  if (res.destroyed) return;
  if (res.headersSent) return res.end();
  const headers = Object.assign(
    {
      "Content-Type": type || "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "Content-Length, Content-Range",
      "Cache-Control": "no-store"
    },
    extra || {}
  );
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  headers["Content-Length"] = Buffer.byteLength(data);
  res.writeHead(status, headers);
  res.end(data);
}
function fail(res, error, status) {
  try {
    const message = error && error.message ? error.message : String(error);
    log("error " + message);
    send(res, status || 502, { error: message });
  } catch (e) {
    guard.noteError("fail", e);
  }
}
function storage() {
  const out = { dir: DATA_DIR, writable: false };
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const probe2 = path.join(DATA_DIR, ".probe");
    fs.writeFileSync(probe2, String(Date.now()));
    fs.unlinkSync(probe2);
    out.writable = true;
    if (fs.statfsSync) {
      const s = fs.statfsSync(DATA_DIR);
      out.freeMB = Math.round(s.bavail * s.bsize / 1048576);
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
function health() {
  return {
    ok: true,
    app: "hush-tv",
    version: VERSION,
    instance: INSTANCE,
    state: shared.state,
    node: process.version,
    tizen: typeof tizen !== "undefined",
    uptime: Math.round((Date.now() - started) / 1e3),
    memoryMB: memoryMB(),
    recentErrors: shared.errors.length,
    storage: storage()
  };
}
var validId = (id) => /^[A-Za-z0-9_-]{1,64}$/.test(id);
var validEpisode = (ep) => /^[0-9]{1,5}(\.[0-9]{1,3})?$/.test(ep);
function play(res, id, episode, mode) {
  const t0 = Date.now();
  miruro.resolveEpisode(id, episode, mode).then((r) => {
    if (!r.sources.length) return send(res, 404, { error: "no " + mode + " sources for this episode" });
    log("resolved " + id + " ep " + episode + " " + r.mode + ": " + r.sources.length + " sources in " + (Date.now() - t0) + " ms, best " + r.sources[0].provider + "/" + r.sources[0].server + " " + (r.sources[0].height || "?") + "p");
    send(res, 200, {
      id: r.id,
      episode: r.episode,
      title: r.title,
      mode: r.mode,
      requested: r.requested,
      previous: r.previous,
      next: r.next,
      streams: r.sources.map((s) => ({
        url: link(s.url, s.hls ? "m3u8" : "mp4", s.referer, s.origin),
        subtitle: s.subtitle ? link(s.subtitle, "vtt", s.referer, s.origin) : null,
        height: s.height,
        codecs: s.codecs,
        server: s.server,
        provider: s.provider,
        track: s.track
      }))
    });
  }).catch((e) => fail(res, e));
}
function capped(range) {
  const m = /^bytes=(\d+)-$/.exec(range || "");
  return m ? "bytes=" + m[1] + "-" + (Number(m[1]) + 8388607) : range;
}
function proxy(req, res, signature, name) {
  const dot = name.lastIndexOf(".");
  const kind = dot > 0 ? name.slice(dot + 1) : "";
  const blob = dot > 0 ? name.slice(0, dot) : "";
  if (!playlist.CONTENT_TYPES[kind]) return send(res, 404, { error: "unknown kind" });
  if (sign(blob) !== signature) return send(res, 403, "bad link", "text/plain");
  const fields = unb64url(blob).split("\n");
  if (fields.length !== 3 || !/^https?:\/\//.test(fields[0])) return send(res, 400, "bad link", "text/plain");
  const upstream = fields[0];
  const referer = fields[1];
  const origin = fields[2];
  const headers = miruro.headersFor(referer, origin);
  if (kind === "m3u8" || kind === "vtt") {
    return net.fetchText(upstream, { headers, timeout: 2e4 }).then((r) => {
      if (r.status < 200 || r.status >= 300) return send(res, 502, "upstream " + r.status, "text/plain");
      const body = kind === "m3u8" ? playlist.rewrite(r.text, r.url, (u, k) => link(u, k, referer, origin)) : playlist.webVTT(r.text);
      send(res, 200, body, playlist.CONTENT_TYPES[kind]);
    }).catch((e) => fail(res, e));
  }
  if (req.headers.range) headers.Range = capped(req.headers.range);
  let upstreamRes = null;
  let closed = false;
  res.on(
    "close",
    guard.safe("proxy close", () => {
      closed = true;
      if (upstreamRes) upstreamRes.destroy();
    })
  );
  net.open(upstream, { headers, timeout: 2e4 }).then((up) => {
    upstreamRes = up;
    up.on("error", () => res.destroy());
    if (closed) return up.destroy();
    const out = {
      "Content-Type": playlist.CONTENT_TYPES[kind],
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "Content-Length, Content-Range",
      "Cache-Control": "no-store"
    };
    if (kind !== "ts" || up.statusCode !== 200) {
      if (up.headers["content-length"]) out["Content-Length"] = up.headers["content-length"];
      if (up.headers["content-range"]) out["Content-Range"] = up.headers["content-range"];
      out["Accept-Ranges"] = "bytes";
      res.writeHead(up.statusCode, out);
      up.pipe(res);
      return;
    }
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
      "data",
      guard.safe("proxy data", (chunk) => {
        if (res.destroyed) return up.destroy();
        if (decided) return res.write(chunk);
        held.push(chunk);
        size += chunk.length;
        if (size >= 7e4) decide();
      })
    );
    up.on(
      "end",
      guard.safe("proxy end", () => {
        if (res.destroyed) return;
        if (!decided) decide();
        res.end();
      })
    );
  }).catch((e) => fail(res, e));
}
function parse(raw) {
  try {
    const url = new URL(raw, "http://local");
    return { url, parts: url.pathname.split("/").filter((p) => p).map((p) => decodeURIComponent(p)) };
  } catch (e) {
    return null;
  }
}
function route(req, res) {
  const parsed = parse(req.url);
  if (!parsed) return send(res, 400, { error: "bad url" });
  const url = parsed.url;
  const parts = parsed.parts;
  if (req.method === "OPTIONS") {
    return send(res, 204, "", "text/plain", {
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Range, Content-Type"
    });
  }
  if (url.pathname === "/health") {
    return send(res, 200, health());
  }
  if (parts[0] === "api" && parts[1] === "log") {
    if (parts.length >= 3) {
      log("page " + parts.slice(2).join("/").slice(0, 600));
      return send(res, 204, "", "text/plain");
    }
    return send(res, 200, lines.join("\n") + "\n", "text/plain; charset=utf-8");
  }
  if (parts[0] === "api" && parts[1] === "anime") {
    const action = parts[2];
    if (action === "search") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q) return send(res, 400, { error: "q is empty" });
      const t0 = Date.now();
      return miruro.search(q).then((shows) => {
        log('search "' + q + '": ' + shows.length + " shows in " + (Date.now() - t0) + " ms");
        send(res, 200, shows);
      }).catch((e) => fail(res, e));
    }
    if (action === "episodes" && parts.length === 4 && validId(parts[3])) {
      return miruro.watchPage(parts[3], "1").then((page) => send(res, 200, miruro.episodes(page))).catch((e) => fail(res, e));
    }
    if (action === "play" && parts.length === 5 && validId(parts[3]) && validEpisode(parts[4])) {
      return play(res, parts[3], parts[4], url.searchParams.get("mode") === "dub" ? "dub" : "sub");
    }
    if (action === "p" && parts.length === 5) return proxy(req, res, parts[3], parts[4]);
  }
  send(res, 404, { error: "not found" });
}
var sockets = /* @__PURE__ */ new Set();
var server = null;
var lan = null;
function track(srv) {
  srv.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {
    });
  });
}
function stop() {
  [server, lan].forEach((srv) => {
    try {
      if (srv) srv.close();
    } catch (e) {
    }
  });
  sockets.forEach((socket) => {
    try {
      socket.destroy();
    } catch (e) {
    }
  });
  try {
    net.close();
  } catch (e) {
  }
}
function handler(where, routeFn) {
  return (req, res) => {
    req.on("error", () => {
    });
    res.on("error", () => {
    });
    if (shared.state === "tripped") return res.destroy();
    try {
      routeFn(req, res);
    } catch (e) {
      guard.noteError(where, e);
      try {
        send(res, 500, { error: "internal error" });
      } catch (e2) {
      }
    }
  };
}
function lanRoute(req, res) {
  if (req.url === "/log") return send(res, 200, lines.join("\n") + "\n", "text/plain; charset=utf-8");
  if (req.url === "/health") return send(res, 200, health());
  send(res, 404, { error: "only /log and /health here" });
}
function probe(callback) {
  let done = false;
  const finish = guard.safe("probe", (result, detail) => {
    if (done) return;
    done = true;
    callback(result, detail);
  });
  try {
    const req = http.get({ host: HOST, port: PORT, path: "/health", agent: false, timeout: 2e3 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        if (body.length < 65536) body += chunk;
      });
      res.on("end", () => {
        let h = null;
        try {
          h = JSON.parse(body);
        } catch (e) {
        }
        if (h && h.app === "hush-tv") finish("ours", h);
        else finish("other", "HTTP " + res.statusCode);
      });
      res.on("error", () => finish("other", "broken answer"));
    });
    req.on("timeout", () => {
      req.destroy();
      finish("other", "no answer in 2 s");
    });
    req.on("error", (e) => finish(e.code === "ECONNREFUSED" ? "free" : "other", e.code || e.message));
  } catch (e) {
    finish("other", e.message);
  }
}
function idle(reason) {
  if (shared.state === "starting") shared.state = shared.owner ? "running" : "idle";
  log(reason);
}
function listen() {
  server = http.createServer(handler("a request", route));
  track(server);
  server.on("clientError", (e, socket) => {
    try {
      socket.destroy();
    } catch (e2) {
    }
  });
  let listening = false;
  server.on("error", (e) => {
    if (listening) return guard.noteError("the server", e);
    server = null;
    idle(e.code === "EADDRINUSE" ? "port " + PORT + " was taken while starting; this copy stays idle" : "could not open port " + PORT + " (" + (e.code || e.message) + "); idle");
  });
  try {
    server.listen(PORT, HOST, () => {
      listening = true;
      shared.state = "running";
      shared.owner = { version: VERSION, instance: INSTANCE, since: started, stop };
      log("hush-tv " + VERSION + " started on " + HOST + ":" + PORT + ", node " + process.version + ", tizen " + (typeof tizen !== "undefined") + ", instance " + INSTANCE);
      listenLan();
    });
  } catch (e) {
    server = null;
    idle("could not open port " + PORT + " (" + e.message + "); idle");
  }
}
function listenLan() {
  if (!LAN_PORT) return;
  lan = http.createServer(handler("the log port", lanRoute));
  track(lan);
  lan.on("clientError", (e, socket) => {
    try {
      socket.destroy();
    } catch (e2) {
    }
  });
  lan.on("error", (e) => {
    log("lan log port " + LAN_PORT + ": " + (e.code || e.message));
    lan = null;
  });
  try {
    lan.listen(LAN_PORT, LAN_HOST, () => log("read-only log on " + LAN_HOST + ":" + LAN_PORT));
  } catch (e) {
    lan = null;
    log("lan log port " + LAN_PORT + ": " + e.message);
  }
}
function start() {
  guard.installGuards();
  shared.copies += 1;
  const copy = shared.copies;
  if (shared.state === "tripped") return log("copy " + copy + " (" + VERSION + "): the kill switch tripped earlier (" + shared.reason + "); idle until the tv restarts");
  if (shared.state === "running" && shared.owner) return log("copy " + copy + " (" + VERSION + "): " + shared.owner.version + " already runs in this process (instance " + shared.owner.instance + "); this copy stays idle");
  if (shared.state === "starting") return log("copy " + copy + " (" + VERSION + "): another copy is starting; this copy stays idle");
  shared.state = "starting";
  probe((result, detail) => {
    if (result === "free") return listen();
    if (result === "ours") return idle("copy " + copy + " (" + VERSION + "): hush-tv " + detail.version + " already answers on port " + PORT + "; this copy stays idle");
    idle("copy " + copy + " (" + VERSION + "): port " + PORT + " is busy with something else (" + detail + "); idle");
  });
}
try {
  start();
  module.exports = { log, health, stop };
} catch (e) {
  guard.noteError("start", e);
}
//# sourceURL=hush-tv/dist/service.js
