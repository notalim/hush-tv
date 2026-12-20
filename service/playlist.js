'use strict';

// hls playlists: variants for ranking, and rewriting every url through the local proxy.
// a port of Hush's HLS.swift (ani-cli's miruro_m3u8 for the ranking)

const { URL } = require('url');

const CONTENT_TYPES = {
  m3u8: 'application/vnd.apple.mpegurl',
  ts: 'video/mp2t',
  m4s: 'video/mp4',
  aac: 'audio/aac',
  key: 'application/octet-stream',
  bin: 'application/octet-stream',
  vtt: 'text/vtt; charset=utf-8',
  mp4: 'video/mp4',
};

function resolve(uri, base) {
  uri = uri.trim();
  if (/^https?:\/\//.test(uri)) return uri;
  try {
    return new URL(uri, base).toString();
  } catch (e) {
    return uri;
  }
}

// an attribute's value from a tag line, quotes removed: RESOLUTION=1920x1080 or URI="…"
function attribute(name, line) {
  const re = new RegExp('[:,]' + name + '=("([^"]*)"|[^,]*)');
  const m = re.exec(line);
  if (!m) return null;
  return m[2] !== undefined ? m[2] : m[1];
}

// a media segment's kind, from its path; hosts dress segments up as .jpg or .png, so anything unknown is ts
function segmentKind(url, fmp4) {
  let path;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch (e) {
    path = url.toLowerCase();
  }
  const dot = path.lastIndexOf('.');
  const ext = dot >= 0 ? path.slice(dot + 1) : '';
  if (ext === 'm3u8') return 'm3u8';
  if (ext === 'aac') return 'aac';
  if (['mp4', 'm4s', 'm4a', 'm4v', 'cmfv', 'cmfa'].indexOf(ext) >= 0) return 'm4s';
  if (ext === 'vtt' || ext === 'webvtt') return 'vtt';
  return fmp4 ? 'm4s' : 'ts';
}

// the variants of a master playlist, tallest first (stable), null when the text isn't a playlist.
// a media playlist comes back as one variant of unknown height
function variants(text, url) {
  if (text.indexOf('#EXTM3U') < 0) return null;
  const lines = text.replace(/\r/g, '').split('\n');
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('#EXT-X-STREAM-INF:') !== 0) continue;
    const next = (lines[i + 1] || '').trim();
    if (!next || next[0] === '#') continue;
    const res = attribute('RESOLUTION', lines[i]);
    const height = res ? parseInt(res.split('x')[1], 10) || null : null;
    found.push({ height, codecs: attribute('CODECS', lines[i]), url: resolve(next, url), order: found.length });
  }
  if (found.length === 0) return [{ height: null, codecs: null, url, order: 0 }];
  return found.sort((a, b) => (b.height || 0) - (a.height || 0) || a.order - b.order);
}

// rewrites every url in a playlist through link(absoluteUrl, kind)
function rewrite(text, base, link) {
  const isMaster = text.indexOf('#EXT-X-STREAM-INF') >= 0;
  const fmp4 = text.indexOf('#EXT-X-MAP') >= 0;
  return text
    .replace(/\r/g, '')
    .split('\n')
    .map((raw) => {
      const line = raw.trim();
      if (!line) return line;
      if (line[0] === '#') return rewriteTag(line, base, fmp4, link);
      const url = resolve(line, base);
      if (url.indexOf('http') !== 0) return line;
      return link(url, isMaster ? 'm3u8' : segmentKind(url, fmp4));
    })
    .join('\n');
}

function rewriteTag(line, base, fmp4, link) {
  const start = line.indexOf('URI="');
  if (start < 0) return line;
  const end = line.indexOf('"', start + 5);
  if (end < 0) return line;
  const url = resolve(line.slice(start + 5, end), base);
  // skd:// and data: keys stay as they are
  if (url.indexOf('http') !== 0) return line;
  const tag = line.slice(0, line.indexOf(':'));
  let kind = 'bin';
  if (['#EXT-X-MEDIA', '#EXT-X-I-FRAME-STREAM-INF', '#EXT-X-RENDITION-REPORT'].indexOf(tag) >= 0) kind = 'm3u8';
  else if (tag === '#EXT-X-KEY' || tag === '#EXT-X-SESSION-KEY') kind = 'key';
  else if (tag === '#EXT-X-MAP') kind = 'm4s';
  else if (tag === '#EXT-X-PART' || tag === '#EXT-X-PRELOAD-HINT') kind = segmentKind(url, fmp4);
  return line.slice(0, start + 5) + link(url, kind) + line.slice(end);
}

// some hosts put a fake image header in front of each transport stream segment. returns how many
// bytes to drop: 0 for real ts, adts, id3 and fragmented mp4
function transportStreamOffset(bytes) {
  const packet = 188;
  if (bytes.length <= packet * 4) return 0;
  if (bytes[0] === 0x47) return 0;
  if (bytes[0] === 0xff && (bytes[1] & 0xf0) === 0xf0) return 0;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return 0;
  const box = bytes.slice(4, 8).toString('latin1');
  if (['ftyp', 'styp', 'moof', 'sidx', 'moov'].indexOf(box) >= 0) return 0;
  const last = bytes.length - packet * 3;
  for (let i = 0; i < last; i++) {
    if (bytes[i] === 0x47 && bytes[i + packet] === 0x47 && bytes[i + packet * 2] === 0x47) {
      if (i + packet * 3 < bytes.length && bytes[i + packet * 3] !== 0x47) continue;
      return i;
    }
  }
  return 0;
}

// subtitles for a <track>: srt becomes webvtt, webvtt passes through
function webVTT(text) {
  text = text.replace(/\r\n/g, '\n');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.indexOf('WEBVTT') === 0) return text;
  return 'WEBVTT\n\n' + text.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
}

module.exports = { CONTENT_TYPES, resolve, attribute, segmentKind, variants, rewrite, transportStreamOffset, webVTT };
