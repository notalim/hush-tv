// hush tv proof of concept page. tizenbrew serves it from jsdelivr at http://127.0.0.1:8081/module/…;
// everything that needs headers or crosses origins goes through the module's own service on 127.0.0.1:8797.
// es2017 only: older tvs run older chromium.
// the page never reloads itself: when the service doesn't answer it says so, checks again with backoff
// and offers Retry. a reload would only start the same wait over
(function () {
  'use strict';

  var PAGE_VERSION = '0.1.2';

  var params = new URLSearchParams(location.search);
  var SVC = params.get('svc') || 'http://127.0.0.1:8797';
  var MAC = params.get('mac'); // optional: mirror log lines to hush on the mac (tv.log), e.g. <mac-ip>:8787
  var AUTO = params.get('auto'); // run search, first result, episode, play without a remote
  var AUTO_EP = params.get('ep') || '1';
  var MODE = params.get('mode') === 'dub' ? 'dub' : 'sub';
  var LEVEL = params.get('level') || 'top'; // top: start on the tallest level, so the log shows the ceiling

  var $ = function (id) { return document.getElementById(id); };
  var video = $('video');
  var state = { hls: null, show: null, streams: [], streamIndex: 0, focus: 0, cap: Number(params.get('cap')) || 0 };
  window.__poc = { page: PAGE_VERSION, service: null, healthTries: 0, search: null, play: null, level: null, frame: null, codecs: {}, errors: [] };

  // ---- log

  // lines reach the service's log (the mac reads it) only while the service answers; until then they wait
  var connected = false;
  var unsent = [];
  function mirror(message) {
    try { new Image().src = SVC + '/api/log/' + encodeURIComponent(message); } catch (e) {}
  }
  function log(message) {
    var line = new Date().toTimeString().slice(0, 8) + ' ' + message;
    var el = $('log');
    el.textContent = (line + '\n' + el.textContent).split('\n').slice(0, 9).join('\n');
    if (connected) mirror(message);
    else if (unsent.length < 40) unsent.push(message);
    if (MAC) { try { new Image().src = 'http://' + MAC + '/api/log/' + encodeURIComponent('hushtv ' + message); } catch (e) {} }
  }

  function getJSON(path) {
    return fetch(SVC + path).catch(lostService).then(function (r) {
      return r.json().then(function (body) {
        if (!r.ok) throw new Error(body && body.error ? body.error : 'HTTP ' + r.status);
        return body;
      });
    });
  }

  // ---- the service: tizenbrew starts it when the module is launched, from a file it fetches first, so it
  // can lag the page. checks back off: 2 s, 4 s, 8 s, 16 s, then every 30 s, plus Retry

  var BACKOFF = [2, 4, 8, 16, 30];
  var health = { failures: 0, timer: null, tick: null, inFlight: false, announced: false, onReady: null };

  function setService(text, cls) {
    $('service').textContent = text;
    $('service').className = 'pill' + (cls ? ' ' + cls : '');
  }

  function showRetry(show, help) {
    $('retry').hidden = !show;
    $('help').hidden = !help;
    $('help').textContent = help || '';
    collectFocus();
    if (show && document.activeElement !== $('query')) setFocus(state.focusables.indexOf($('retry')));
  }

  function fetchHealth() {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 4000);
    return fetch(SVC + '/health', ctrl ? { signal: ctrl.signal, cache: 'no-store' } : { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (h) { clearTimeout(timer); return h; }, function (err) { clearTimeout(timer); throw err; });
  }

  function checkService() {
    if (health.inFlight) return;
    clearTimeout(health.timer);
    clearInterval(health.tick);
    health.inFlight = true;
    window.__poc.healthTries++;
    setService('service: checking…', '');
    fetchHealth().then(function (h) {
      health.inFlight = false;
      if (!h || h.app !== 'hush-tv') throw new Error('port 8797 answers, but not with Hush TV');
      serviceUp(h);
    }).catch(function (err) {
      health.inFlight = false;
      serviceDown(err);
    });
  }

  function serviceDown(err) {
    connected = false;
    var wait = BACKOFF[Math.min(health.failures, BACKOFF.length - 1)];
    health.failures++;
    var reason = /not with Hush TV/.test(err.message) ? err.message : 'not answering';
    if (health.failures === 1 || health.failures % 5 === 0) log('service ' + reason + ' (check ' + health.failures + ')');
    var left = wait;
    var show = function () {
      setService('service: ' + reason + ' · next check in ' + left + ' s', 'bad');
    };
    show();
    showRetry(true, health.failures >= 3
      ? 'The Hush TV service has not answered for a while. Press Retry, or restart the TV if it stays like this. Reopening the module does not restart the service.'
      : 'The Hush TV service starts when the module opens and can take a few seconds.');
    health.tick = setInterval(function () { left = Math.max(0, left - 1); show(); }, 1000);
    health.timer = setTimeout(checkService, wait * 1000);
  }

  function serviceUp(h) {
    connected = true;
    health.failures = 0;
    unsent.splice(0).forEach(mirror);
    window.__poc.service = h;
    showRetry(false, h.version !== PAGE_VERSION
      ? 'This page is ' + PAGE_VERSION + ' but the running service is ' + h.version + '. The service only updates when the TV restarts.'
      : '');
    setService('service ' + h.version + ' · node ' + h.node + ' · storage ' + (h.storage.writable ? h.storage.dir : 'not writable'), h.version === PAGE_VERSION ? 'ok' : 'warn');
    if (health.announced) { log('service answering again'); return; }
    health.announced = true; // "service ready" goes to the log once per page
    log('service ready ' + h.version + ' node=' + h.node + ' tizen=' + h.tizen + ' rss=' + h.memoryMB + 'MB storage=' + h.storage.dir + ' writable=' + h.storage.writable + (h.storage.freeMB ? ' free=' + h.storage.freeMB + 'MB' : ''));
    if (health.onReady) health.onReady(h);
  }

  // a request that can't reach the service at all sends the page back to checking it
  function lostService(err) {
    if (err && err.name === 'TypeError' && connected) { connected = false; checkService(); }
    throw err;
  }

  // ---- what this tv's media source extensions say they decode

  var CODECS = [
    ['H.264 High', 'video/mp4; codecs="avc1.640028"', 'video/mp4; codecs="avc1.640033"'],
    ['HEVC Main10', 'video/mp4; codecs="hvc1.2.4.L120.B0"', 'video/mp4; codecs="hvc1.2.4.L153.B0"'],
    ['VP9 profile 0', 'video/webm; codecs="vp09.00.40.08"', 'video/webm; codecs="vp09.00.50.08"'],
    ['VP9 profile 2 (HDR)', 'video/webm; codecs="vp09.02.40.10"', 'video/webm; codecs="vp09.02.50.10"'],
    ['AV1 Main', 'video/mp4; codecs="av01.0.08M.08"', 'video/mp4; codecs="av01.0.12M.08"'],
  ];

  function probe(type, width, height) {
    var mse = window.MediaSource && MediaSource.isTypeSupported(type);
    // samsung's chromium reads width, height and framerate in isTypeSupported like cobalt does; desktop chrome ignores them
    var sized = window.MediaSource && MediaSource.isTypeSupported(type + '; width=' + width + '; height=' + height + '; framerate=30');
    if (!navigator.mediaCapabilities) return Promise.resolve({ mse: mse, sized: sized, smooth: null });
    return navigator.mediaCapabilities
      .decodingInfo({ type: 'media-source', video: { contentType: type, width: width, height: height, bitrate: height > 1080 ? 20000000 : 6000000, framerate: 30 } })
      .then(function (info) { return { mse: mse, sized: sized, supported: info.supported, smooth: info.smooth }; })
      .catch(function () { return { mse: mse, sized: sized, smooth: null }; });
  }

  function codecTable() {
    var body = document.querySelector('#codecs tbody');
    return Promise.all(CODECS.map(function (c) {
      return Promise.all([probe(c[1], 1920, 1080), probe(c[2], 3840, 2160)]).then(function (r) {
        var cell = function (x) {
          var ok = x.mse && x.sized !== false;
          return '<td class="' + (ok ? 'yes' : 'no') + '">' + (x.mse ? 'mse' : 'no mse') + (x.sized === false ? ', sized no' : '') + (x.smooth === false ? ', not smooth' : '') + '</td>';
        };
        window.__poc.codecs[c[0]] = { p1080: r[0], p2160: r[1] };
        return '<tr><td>' + c[0] + '</td>' + cell(r[0]) + cell(r[1]) + '</tr>';
      });
    })).then(function (rows) {
      body.innerHTML = rows.join('');
      var summary = Object.keys(window.__poc.codecs).map(function (k) {
        var x = window.__poc.codecs[k];
        return k + ' 1080=' + (x.p1080.mse ? 'y' : 'n') + ' 2160=' + (x.p2160.mse ? (x.p2160.sized === false ? 'sized-n' : 'y') : 'n');
      });
      log('codecs ' + summary.join('; '));
    });
  }

  // ---- search, episodes, play

  function search(q) {
    log('search "' + q + '"');
    var t0 = Date.now();
    return getJSON('/api/anime/search?q=' + encodeURIComponent(q)).then(function (shows) {
      window.__poc.search = { query: q, count: shows.length, ms: Date.now() - t0 };
      log('search "' + q + '": ' + shows.length + ' shows in ' + (Date.now() - t0) + ' ms');
      $('results').innerHTML = shows.slice(0, 5).map(function (s, i) {
        return '<li data-i="' + i + '" tabindex="0"><img src="' + (s.cover || '') + '" alt=""><div><div>' + escapeHTML(s.title) + '</div><div class="meta">' + [s.format, s.year, s.sub ? 'sub ' + s.sub : '', s.dub ? 'dub ' + s.dub : ''].filter(Boolean).join(' · ') + '</div></div></li>';
      }).join('');
      $('episodes').innerHTML = '';
      state.shows = shows;
      Array.prototype.forEach.call(document.querySelectorAll('#results li'), function (li) {
        li.onclick = function () { pickShow(shows[Number(li.dataset.i)]); };
      });
      collectFocus();
      return shows;
    });
  }

  function pickShow(show) {
    state.show = show;
    log('episodes for ' + show.title);
    return getJSON('/api/anime/episodes/' + encodeURIComponent(show.id)).then(function (list) {
      $('episodes').innerHTML = list.slice(0, 40).map(function (e) {
        return '<li data-ep="' + e.number + '" tabindex="0">' + e.number + '</li>';
      }).join('');
      Array.prototype.forEach.call(document.querySelectorAll('#episodes li'), function (li) {
        li.onclick = function () { play(show, li.dataset.ep); };
      });
      collectFocus();
      return list;
    });
  }

  function play(show, episode) {
    log('resolve ' + show.title + ' ep ' + episode + ' ' + MODE);
    var t0 = Date.now();
    return getJSON('/api/anime/play/' + encodeURIComponent(show.id) + '/' + encodeURIComponent(episode) + '?mode=' + MODE).then(function (p) {
      window.__poc.play = { id: show.id, episode: episode, mode: p.mode, streams: p.streams.length, ms: Date.now() - t0 };
      log('resolved in ' + (Date.now() - t0) + ' ms: ' + p.streams.map(function (s) { return s.provider + '/' + s.server + ' ' + (s.height || '?') + 'p'; }).join(', '));
      state.streams = p.streams;
      state.streamIndex = 0;
      state.cap = Number(params.get('cap')) || 0;
      $('overlay').textContent = show.title + ' · episode ' + episode + (p.title ? ' · ' + p.title : '');
      return startStream();
    });
  }

  function startStream() {
    var s = state.streams[state.streamIndex];
    if (!s) { log('no stream played'); return; }
    $('f-stream').textContent = s.provider + ' / ' + s.server + ' (' + s.track + ')';
    if (state.hls) { state.hls.destroy(); state.hls = null; }
    if (!window.Hls || !Hls.isSupported()) { log('hls.js not supported here'); return; }
    var hls = new Hls({ maxBufferLength: 30, maxMaxBufferLength: 60, backBufferLength: 30, capLevelToPlayerSize: false, fragLoadingMaxRetry: 4 });
    state.hls = hls;
    var url = SVC + s.url;
    hls.on(Hls.Events.MANIFEST_PARSED, function (e, data) {
      var levels = data.levels.map(function (l) { return (l.height || '?') + 'p ' + (l.videoCodec || '') + ' ' + Math.round((l.bitrate || 0) / 1000) + 'k'; });
      $('f-levels').textContent = levels.join(' · ');
      log('levels ' + levels.join(', '));
      // the tallest level, or the tallest under the cap once this tv refused a taller one
      var top = -1;
      data.levels.forEach(function (l, i) {
        if (state.cap && (l.height || 0) > state.cap) return;
        if (top < 0 || (l.height || 0) >= (data.levels[top].height || 0)) top = i;
      });
      if (state.cap && top >= 0) hls.autoLevelCapping = top;
      if (LEVEL === 'top' && top >= 0 && data.levels.length > 1) hls.currentLevel = top;
      video.play().catch(function (err) { log('play() refused: ' + err.message + ' (muted retry)'); video.muted = true; video.play().catch(function () {}); });
    });
    hls.on(Hls.Events.LEVEL_SWITCHED, function (e, data) {
      var l = hls.levels[data.level];
      var text = (l.height || '?') + 'p (' + (l.width || '?') + 'x' + (l.height || '?') + ', ' + (l.videoCodec || '?') + ', ' + Math.round((l.bitrate || 0) / 1000) + ' kbps)';
      $('f-level').textContent = text;
      window.__poc.level = { height: l.height, width: l.width, codec: l.videoCodec, bitrate: l.bitrate };
      log('playing level ' + text);
    });
    hls.on(Hls.Events.BUFFER_CODECS, function (e, data) {
      var v = data.video || data.audiovideo;
      if (!v) return;
      window.__poc.codec = v.codec;
      log('buffer codecs video=' + v.codec + (data.audio ? ' audio=' + data.audio.codec : '') + ' container=' + (v.container || '?'));
    });
    hls.on(Hls.Events.ERROR, function (e, data) {
      if (!data.fatal) return;
      window.__poc.errors.push(data.details);
      var level = hls.levels && hls.levels[hls.currentLevel];
      log('hls.js fatal ' + data.type + ' ' + data.details + ' on ' + s.provider + '/' + s.server + (level ? ' at ' + level.height + 'p' : ''));
      hls.destroy();
      state.hls = null;
      // samsung documents mse h.264 up to 1080p only: a media error on a taller level retries the same stream capped at 1080p
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && level && level.height > 1080 && !state.cap) {
        state.cap = 1080;
        log('this tv refused ' + level.height + 'p, retrying capped at 1080p');
      } else {
        state.streamIndex += 1;
      }
      startStream();
    });
    hls.loadSource(url);
    hls.attachMedia(video);
  }

  var framesLogged = 0;
  function frame() {
    if (!video.videoWidth) return;
    var q = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
    var text = video.videoWidth + 'x' + video.videoHeight + (q ? ', ' + q.totalVideoFrames + ' frames, ' + q.droppedVideoFrames + ' dropped' : '');
    $('f-frame').textContent = text;
    window.__poc.frame = { width: video.videoWidth, height: video.videoHeight, time: video.currentTime, frames: q && q.totalVideoFrames, dropped: q && q.droppedVideoFrames };
    return text;
  }
  video.addEventListener('playing', function () { log('video playing, frame ' + frame()); });
  video.addEventListener('resize', function () { log('video frame size ' + video.videoWidth + 'x' + video.videoHeight); });
  setInterval(function () {
    var text = frame();
    if (text && !video.paused && framesLogged < 3 && video.currentTime > 8 * (framesLogged + 1)) {
      framesLogged++;
      log('at ' + Math.round(video.currentTime) + ' s: ' + text);
    }
  }, 1000);

  // ---- remote: arrows move through one flat list, enter picks, back leaves full screen

  function collectFocus() {
    state.focusables = Array.prototype.slice.call(document.querySelectorAll('#retry:not([hidden]), #query, #go, #results li, #episodes li'));
    setFocus(Math.min(state.focus, state.focusables.length - 1));
  }

  function setFocus(i) {
    if (!state.focusables || !state.focusables.length) return;
    state.focus = Math.max(0, Math.min(i, state.focusables.length - 1));
    state.focusables.forEach(function (el, j) { el.classList.toggle('focus', j === state.focus); });
    var el = state.focusables[state.focus];
    if (el.id === 'query') el.focus(); else if (document.activeElement && document.activeElement.id === 'query') document.activeElement.blur();
  }

  document.addEventListener('keydown', function (e) {
    var k = e.keyCode;
    if (k === 10009 || k === 27) { // back, escape
      if ($('stage').classList.contains('full')) { $('stage').classList.remove('full'); e.preventDefault(); }
      return;
    }
    if (k === 415 || k === 19 || k === 10252) { video.paused ? video.play() : video.pause(); return; } // play, pause, play/pause
    if (k === 37 || k === 38) { setFocus(state.focus - 1); e.preventDefault(); }
    else if (k === 39 || k === 40) { setFocus(state.focus + 1); e.preventDefault(); }
    else if (k === 13) {
      var el = state.focusables && state.focusables[state.focus];
      if (el && el.id !== 'query') { el.click(); e.preventDefault(); }
    } else if (k === 70 || k === 406) { $('stage').classList.toggle('full'); } // f, blue
    else if (k === 403) { runAuto('frieren', '1'); } // red: the 1080p test
    else if (k === 405) { runAuto('one piece', '1'); } // yellow: the episode with a 2160p h.264 level
  });

  $('search-form').addEventListener('submit', function (e) {
    e.preventDefault();
    search($('query').value.trim()).catch(function (err) { log('search failed: ' + err.message); });
  });

  function escapeHTML(s) {
    return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }

  // search, first result, one episode, play: the test without a remote
  function runAuto(query, episode) {
    $('query').value = query;
    return search(query).then(function (shows) {
      if (!shows.length) throw new Error('no results for ' + query);
      return pickShow(shows[0]).then(function () { return play(shows[0], episode); });
    }).catch(function (err) { log('auto failed: ' + err.message); });
  }

  $('retry').addEventListener('click', function () { log('retry pressed'); checkService(); });

  // ---- boot

  log('boot ' + PAGE_VERSION + ' origin=' + location.origin + ' tizen=' + (typeof tizen !== 'undefined') + ' webapis=' + (typeof webapis !== 'undefined') + ' ua=' + navigator.userAgent);
  collectFocus();
  codecTable();
  health.onReady = function () {
    if (AUTO) return runAuto(AUTO, AUTO_EP);
    log('ready: red runs frieren 1 (1080p), yellow runs one piece 1 (2160p h.264)');
  };
  checkService();
})();
