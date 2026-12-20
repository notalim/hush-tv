// hush tv proof of concept page. tizenbrew serves it from jsdelivr at http://127.0.0.1:8081/module/…;
// everything that needs headers or crosses origins goes through the module's own service on 127.0.0.1:8797.
// es2017 only: older tvs run older chromium
(function () {
  'use strict';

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
  window.__poc = { service: null, search: null, play: null, level: null, frame: null, codecs: {}, errors: [] };

  // ---- log

  function log(message) {
    var line = new Date().toTimeString().slice(0, 8) + ' ' + message;
    var el = $('log');
    el.textContent = (line + '\n' + el.textContent).split('\n').slice(0, 9).join('\n');
    try { new Image().src = SVC + '/api/log/' + encodeURIComponent(message); } catch (e) {}
    if (MAC) { try { new Image().src = 'http://' + MAC + '/api/log/' + encodeURIComponent('hushtv ' + message); } catch (e) {} }
  }

  function getJSON(path) {
    return fetch(SVC + path).then(function (r) {
      return r.json().then(function (body) {
        if (!r.ok) throw new Error(body && body.error ? body.error : 'HTTP ' + r.status);
        return body;
      });
    });
  }

  // ---- the service starts when tizenbrew launches the module, from a file it fetches first, so it can lag the page

  function waitForService(tries) {
    return fetch(SVC + '/health').then(function (r) { return r.json(); }).catch(function () {
      if (tries <= 0) throw new Error('service did not answer at ' + SVC);
      $('service').textContent = 'service: starting…';
      return new Promise(function (ok) { setTimeout(ok, 500); }).then(function () { return waitForService(tries - 1); });
    });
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
    state.focusables = Array.prototype.slice.call(document.querySelectorAll('#query, #go, #results li, #episodes li'));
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

  // ---- boot

  log('boot origin=' + location.origin + ' tizen=' + (typeof tizen !== 'undefined') + ' webapis=' + (typeof webapis !== 'undefined') + ' ua=' + navigator.userAgent);
  collectFocus();
  codecTable();
  waitForService(60)
    .then(function (h) {
      window.__poc.service = h;
      $('service').textContent = 'service ' + h.version + ' · node ' + h.node + ' · storage ' + (h.storage.writable ? h.storage.dir : 'not writable');
      $('service').className = 'pill ok';
      log('service ' + h.version + ' node=' + h.node + ' tizen=' + h.tizen + ' rss=' + h.memoryMB + 'MB storage=' + h.storage.dir + ' writable=' + h.storage.writable + (h.storage.freeMB ? ' free=' + h.storage.freeMB + 'MB' : ''));
      if (AUTO) return runAuto(AUTO, AUTO_EP);
      log('ready: red runs frieren 1 (1080p), yellow runs one piece 1 (2160p h.264)');
    })
    .catch(function (err) {
      window.__poc.errors.push(err.message);
      $('service').textContent = 'service: ' + err.message;
      $('service').className = 'pill bad';
      log('error ' + err.message);
    });
})();
