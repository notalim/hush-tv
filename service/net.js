'use strict';

// a small http client over node's own http and https modules: the tv's service runtime is node 12 to 18
// depending on the year, with no global fetch before 18 and no npm modules, so nothing else is assumed

const http = require('http');
const https = require('https');
const zlib = require('zlib');
const { URL } = require('url');

const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const keepAlive = {
  http: new http.Agent({ keepAlive: true, maxSockets: 8 }),
  https: new https.Agent({ keepAlive: true, maxSockets: 8 }),
};

// opens a request and resolves with the upstream response once headers arrive, following redirects.
// the caller reads or pipes the body. headers are sent as given, so referer and origin go out as the host wants
function open(url, options) {
  options = options || {};
  const redirects = options.redirects === undefined ? 5 : options.redirects;
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (e) {
      return reject(new Error('bad url ' + url));
    }
    const lib = target.protocol === 'https:' ? https : http;
    const headers = Object.assign({ 'User-Agent': AGENT, Accept: '*/*' }, options.headers || {});
    let req;
    // everything a host sends back (a bad Location, odd header values) ends as a rejection, never a throw
    // inside a socket callback, where it would reach the shared process
    try {
      req = lib.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || undefined,
          path: target.pathname + target.search,
          method: options.method || 'GET',
          headers,
          agent: target.protocol === 'https:' ? keepAlive.https : keepAlive.http,
        },
        (res) => {
          res.on('error', () => {});
          const location = res.headers.location;
          if (res.statusCode >= 300 && res.statusCode < 400 && location && redirects > 0) {
            res.resume();
            let next;
            try {
              next = new URL(location, target).toString();
            } catch (e) {
              reject(new Error('bad redirect from ' + target.hostname));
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
      reject(new Error('request to ' + target.hostname + ' refused: ' + e.message));
      return;
    }
    req.setTimeout(options.timeout || 15000, () => req.destroy(new Error('timeout ' + target.hostname)));
    req.on('error', reject);
    req.end();
  });
}

// reads a whole body, inflating gzip or deflate
function readAll(res, limit) {
  limit = limit || 16 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    let stream = res;
    const encoding = (res.headers['content-encoding'] || '').toLowerCase();
    if (encoding === 'gzip') stream = res.pipe(zlib.createGunzip());
    else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
    else if (encoding === 'br' && zlib.createBrotliDecompress) stream = res.pipe(zlib.createBrotliDecompress());
    const chunks = [];
    let size = 0;
    stream.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        res.destroy();
        reject(new Error('body over ' + limit + ' bytes'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
    res.on('error', reject);
  });
}

// a whole response: status, headers, body and the url after redirects
function fetchBuffer(url, options) {
  options = options || {};
  const headers = Object.assign({ 'Accept-Encoding': 'gzip, deflate' }, options.headers || {});
  return open(url, Object.assign({}, options, { headers })).then((res) =>
    readAll(res).then((body) => ({ status: res.statusCode, headers: res.headers, url: res.finalUrl, body }))
  );
}

function fetchText(url, options) {
  return fetchBuffer(url, options).then((r) => Object.assign(r, { text: r.body.toString('utf8') }));
}

// frees the kept-alive upstream sockets, for the kill switch
function close() {
  keepAlive.http.destroy();
  keepAlive.https.destroy();
}

module.exports = { AGENT, open, readAll, fetchBuffer, fetchText, close };
