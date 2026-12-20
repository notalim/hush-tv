'use strict';

// the safety net for a shared process. tizenbrew runs this service inside samsung's wrt-service, in the
// same node process as tizenbrew's own service and other modules' services. on tizen 9 that is node 18,
// where one uncaught exception or one unhandled rejection, from any of them, ends the whole process.
// tizenbrew 2.0.5 can't start its service again on tizen 9: its page reloads on "Service started."
// until the tv restarts. so:
// - process-wide handlers log every uncaught exception and unhandled rejection and never rethrow;
// - errors from this service count toward a kill switch: 3 within 60 s, and the service closes its
//   servers and stays idle until the tv restarts;
// - the state lives on the process object, so a second copy of the service (a relaunch in a fresh
//   context) finds the first one and stays idle

// the bundle ends with this sourceURL, so stack frames from this service name it
const SOURCE = 'hush-tv/dist/service.js';
const KEY = typeof Symbol === 'function' && Symbol.for ? Symbol.for('hush-tv.service') : '__hushTvService';
const LIMIT = 3;
const WINDOW = 60000;

function shared() {
  let s = process[KEY];
  if (!s) {
    s = { state: 'new', lines: [], errors: [], guarded: false, owner: null, copies: 0 };
    try {
      Object.defineProperty(process, KEY, { value: s, configurable: true });
    } catch (e) {
      process[KEY] = s;
    }
  }
  return s;
}

// a ring buffer the page and the mac can read, since the tv's console is out of sight.
// every copy writes to the same one, so the running copy's /log shows what later copies did
function log(message) {
  try {
    const line = new Date().toTimeString().slice(0, 8) + ' ' + message;
    const lines = shared().lines;
    lines.push(line);
    if (lines.length > 400) lines.shift();
    console.log('[hush-tv] ' + line);
  } catch (e) {}
}

function describe(error) {
  try {
    if (error && error.stack) return String(error.stack).split('\n').slice(0, 3).join(' | ');
    if (error && error.message) return String(error.message);
    return String(error);
  } catch (e) {
    return 'unprintable error';
  }
}

function ours(error) {
  try {
    return !!(error && error.stack && String(error.stack).indexOf(SOURCE) >= 0);
  } catch (e) {
    return false;
  }
}

// an error of this service: logged, and counted toward the kill switch while the service runs
function noteError(where, error) {
  try {
    const s = shared();
    log('error in ' + where + ': ' + describe(error));
    if (s.state !== 'running') return;
    const now = Date.now();
    s.errors = s.errors.filter((t) => now - t < WINDOW);
    s.errors.push(now);
    if (s.errors.length >= LIMIT) trip(s.errors.length + ' errors within ' + WINDOW / 1000 + ' s');
  } catch (e) {}
}

function trip(reason) {
  const s = shared();
  if (s.state === 'tripped') return;
  s.state = 'tripped';
  s.reason = reason;
  log('kill switch: ' + reason + '. closing ports; idle until the tv restarts');
  try {
    if (s.owner && s.owner.stop) s.owner.stop();
  } catch (e) {
    log('stopping failed: ' + describe(e));
  }
}

// once per process, whichever copy comes first. the handlers look up the shared state on every call,
// so they keep working after the copy that installed them went idle
function installGuards() {
  const s = shared();
  if (s.guarded) return;
  s.guarded = true;
  const handle = (kind, error) => {
    try {
      if (ours(error)) noteError('this service (' + kind + ')', error);
      else log(kind + " outside this service's code, process kept running: " + describe(error));
    } catch (e) {}
  };
  try {
    process.on('uncaughtException', function hushTvUncaughtException(error) {
      handle('uncaught exception', error);
    });
    process.on('unhandledRejection', function hushTvUnhandledRejection(reason) {
      handle('unhandled rejection', reason);
    });
  } catch (e) {
    log('could not add process error handlers: ' + describe(e));
  }
}

// a callback that never throws: an error inside goes to noteError
function safe(where, fn) {
  return function () {
    try {
      return fn.apply(this, arguments);
    } catch (e) {
      noteError(where, e);
    }
  };
}

module.exports = { SOURCE, LIMIT, WINDOW, shared, log, describe, ours, noteError, trip, installGuards, safe };
