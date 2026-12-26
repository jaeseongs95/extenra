'use strict';
const { BOUNDED_READ_FAILURE_KINDS } = require('../../core/domain-enums');

/**
 * Zero-dependency Ephemeral LAN QR Userscript Delivery Server (v2.7.0 — SOLID #0).
 *
 * - Pure `node:http` + `node:os` + `node:crypto` + `qr-ascii.js` (0 external deps, 0 vendor literals).
 * - Protects local userscript transfer with a 128-bit cryptographic random path token.
 * - Strict exact-path allowlist (`/<token>/`, `/<token>/install`, `/<token>/<userscript>`,
 *   `/<token>/<meta>`, `/<token>/<hostLib>`), rejecting wrong tokens, non-GET/HEAD methods,
 *   and path traversal with 404/405.
 * - Sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
 *   `X-Frame-Options: DENY`, and `frame-ancestors 'none'` CSP on the install landing page.
 * - Auto-shuts down after `ttlSec` (default 300s) or immediately after the first `.user.js`
 *   download when `once: true`.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { renderQrAscii } = require('./qr-ascii');
const {
  lstatSafeNoFollow,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
} = require('../fs-safety');

const DEFAULT_TTL_SEC = 300;
const MIN_TTL_SEC = 5;
const MAX_TTL_SEC = 3600;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;
const BASELINE_CSP = "frame-ancestors 'none'";

const _FunctionCall = Function.prototype.call;
const _ObjectEntries = Object.entries;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = _FunctionCall.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _ArraySort = _FunctionCall.bind(Array.prototype.sort);
const _Set = Set;
const _SetAdd = _FunctionCall.bind(Set.prototype.add);
const _SetHas = _FunctionCall.bind(Set.prototype.has);
const _Boolean = Boolean;
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _NumberIsInteger = Number.isInteger;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathFloor = Math.floor;
const _String = String;
const _StringTrim = _FunctionCall.bind(String.prototype.trim);
const _StringToLowerCase = _FunctionCall.bind(String.prototype.toLowerCase);
const _StringIncludes = _FunctionCall.bind(String.prototype.includes);
const _StringEndsWith = _FunctionCall.bind(String.prototype.endsWith);
const _RegExpExec = _FunctionCall.bind(RegExp.prototype.exec);

function readOwn(obj, key, defaultVal) {
  if (!obj || typeof obj !== 'object') return defaultVal;
  return _ObjectHasOwn(obj, key) && obj[key] !== undefined ? obj[key] : defaultVal;
}

function escapeHtmlText(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isRegularNonSymlinkFile(filePath) {
  try {
    const st = lstatSafeNoFollow(filePath);
    return Boolean(st && st.isFile() && !st.isSymbolicLink() && (typeof st.nlink !== 'number' || st.nlink <= 1) && st.size > 0 && st.size <= MAX_ASSET_BYTES);
  } catch (_err) {
    return false;
  }
}

function formatHostForUrl(rawHost) {
  const host = String(rawHost || '').trim();
  if (!host) return '127.0.0.1';
  if (host.includes(':') && !host.startsWith('[')) {
    return `[${host}]`;
  }
  return host;
}

function isPrivateLanIpv4(addr) {
  if (typeof addr !== 'string') return false;
  if (addr.startsWith('192.168.')) return true;
  if (addr.startsWith('10.')) return true;
  const m = /^172\.(\d+)\./.exec(addr);
  if (m) {
    const second = Number(m[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

/**
 * Handles pick lan ipv4 address within remote lan server.
 *
 * @param {unknown} [networkInterfaces]
 * @returns {Record<string, unknown>}
 */
function pickLanIpv4Address(networkInterfaces = null) {
  const ifaces = networkInterfaces || os.networkInterfaces();
  const privateCandidates = [];
  const otherCandidates = [];

  for (const [name, entries] of _ObjectEntries(ifaces || {})) {
    if (!_ArrayIsArray(entries)) continue;
    const lowerName = _StringToLowerCase(_String(name || ''));
    const isVirtual =
      lowerName.includes('vethernet') ||
      lowerName.includes('wsl') ||
      lowerName.includes('docker') ||
      lowerName.includes('vbox') ||
      lowerName.includes('vmware') ||
      lowerName.includes('tailscale') ||
      lowerName.includes('loopback');

    for (let i = 0; i < entries.length; i += 1) {
      if (!_ObjectHasOwn(entries, i)) continue;
      const ent = entries[i];
      if (!ent || typeof ent !== 'object' || readOwn(ent, 'internal', false)) continue;
      const family = readOwn(ent, 'family', null);
      const addr = readOwn(ent, 'address', null);
      const isV4 = family === 'IPv4' || family === 4;
      if (!isV4 || typeof addr !== 'string' || !addr) continue;
      if (addr.startsWith('169.254.')) continue; // link-local APIPA
      const item = { address: addr, isVirtual, name };
      if (isPrivateLanIpv4(addr)) {
        privateCandidates[privateCandidates.length] = item;
      } else {
        otherCandidates[otherCandidates.length] = item;
      }
    }
  }

  _ArraySort(privateCandidates, (a, b) => _Number(a.isVirtual) - _Number(b.isVirtual));
  _ArraySort(otherCandidates, (a, b) => _Number(a.isVirtual) - _Number(b.isVirtual));

  if (privateCandidates.length > 0) return privateCandidates[0].address;
  if (otherCandidates.length > 0) return otherCandidates[0].address;
  return '127.0.0.1';
}

/**
 * Resolves dist assets.
 *
 * @param {string} distDir
 * @returns {Record<string, unknown>}
 */
function resolveDistAssets(distDir) {
  if (!distDir || typeof distDir !== 'string') {
    throw new Error('ERR_REMOTE_DIST_DIR_REQUIRED');
  }
  const absDir = path.resolve(distDir);
  let dirStat = null;
  try {
    dirStat = lstatSafeNoFollow(absDir);
  } catch (_err) {
    dirStat = null;
  }
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`ERR_REMOTE_DIST_NOT_FOUND:${absDir}`);
  }

  let manifest = null;
  const manifestPath = path.join(absDir, 'build-manifest.json');
  const manifestRead = readFileBoundedNoFollowSync(manifestPath, {
    maxBytes: MAX_ASSET_BYTES,
    encoding: 'utf8',
  });
  const manifestText = readOwn(manifestRead, 'text', null);
  if (readOwn(manifestRead, 'ok', false) === true && typeof manifestText === 'string') {
    try {
      manifest = JSON.parse(manifestText);
    } catch (_err) {
      manifest = null;
    }
  }

  const manifestFilesObj = readOwn(manifest, 'files', null);
  const manifestFiles =
    manifestFilesObj && typeof manifestFilesObj === 'object' ? _ObjectKeys(manifestFilesObj) : [];
  const dirEntries = fs.readdirSync(absDir);
  const seenCandidates = new _Set();
  const candidatePool = [];
  const appendCandidates = (list) => {
    for (let i = 0; i < list.length; i += 1) {
      if (!_ObjectHasOwn(list, i)) continue;
      const name = list[i];
      if (
        typeof name !== 'string' ||
        _StringIncludes(name, '/') ||
        _StringIncludes(name, '\\') ||
        _RegExpExec(SAFE_FILENAME_RE, name) === null ||
        _SetHas(seenCandidates, name)
      ) {
        continue;
      }
      _SetAdd(seenCandidates, name);
      candidatePool[candidatePool.length] = name;
    }
  };
  appendCandidates(manifestFiles);
  appendCandidates(dirEntries);

  function findValidBySuffix(suffix) {
    let name = null;
    for (let i = 0; i < candidatePool.length; i += 1) {
      if (_StringEndsWith(candidatePool[i], suffix)) {
        name = candidatePool[i];
        break;
      }
    }
    if (!name) return null;
    const full = path.join(absDir, name);
    if (!isRegularNonSymlinkFile(full)) return null;
    return { fileName: name, filePath: full };
  }

  const userscript = findValidBySuffix('.user.js');
  if (!userscript) {
    throw new Error(`ERR_REMOTE_USERSCRIPT_NOT_FOUND:${absDir}`);
  }
  const meta = findValidBySuffix('.meta.js');
  const hostLib = findValidBySuffix('.lib.js');

  const rawBuildSha8 = readOwn(manifest, 'buildSha8', null);
  const rawAddonCount = readOwn(manifest, 'addonCount', null);
  return {
    distDir: absDir,
    buildSha8: typeof rawBuildSha8 === 'string' ? rawBuildSha8 : null,
    addonCount: _NumberIsInteger(rawAddonCount) ? rawAddonCount : null,
    userscript,
    meta,
    hostLib,
  };
}

function buildInstallLandingHtml(rawOptions = null) {
  const userscriptUrl = readOwn(rawOptions, 'userscriptUrl', '');
  const userscriptFileName = readOwn(rawOptions, 'userscriptFileName', '');
  const metaUrl = readOwn(rawOptions, 'metaUrl', null);
  const buildSha8 = readOwn(rawOptions, 'buildSha8', null);
  const addonCount = readOwn(rawOptions, 'addonCount', null);
  const safeUrl = escapeHtmlText(userscriptUrl);
  const safeName = escapeHtmlText(userscriptFileName);
  const safeMeta = metaUrl ? escapeHtmlText(metaUrl) : '';
  const metaBadge = buildSha8 ? `SHA ${escapeHtmlText(buildSha8)}` : 'Local bundle';
  const addonBadge = Number.isInteger(addonCount) ? `${addonCount} addon(s)` : 'Local';

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
    '<title>Remote Web Userscript Install</title>',
    '<style>',
    'body{margin:0;padding:24px 16px;font-family:system-ui,-apple-system,sans-serif;background:#0d1117;color:#e6edf3;line-height:1.5;word-break:keep-all;overflow-wrap:break-word;}',
    '.card{max-width:460px;margin:0 auto;background:#161b22;border:1px solid #30363d;border-radius:14px;padding:20px;}',
    'h1{margin:0 0 8px;font-size:18px;}',
    'p{margin:0 0 14px;color:#8b949e;font-size:14px;}',
    '.meta{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;font-size:12px;color:#a5d6ff;}',
    '.pill{background:rgba(121,192,255,.14);border-radius:999px;padding:3px 10px;}',
    'a.btn{display:block;text-align:center;min-height:44px;line-height:44px;border-radius:10px;background:#238636;color:#fff;font-weight:600;text-decoration:none;font-size:15px;}',
    'a.sub{display:flex;align-items:center;justify-content:center;min-height:28px;margin-top:10px;padding:4px 8px;color:#79c0ff;font-size:13px;}',
    'a.btn:focus-visible,a.sub:focus-visible{outline:2px solid #79c0ff;outline-offset:2px;}',
    'ol{margin:16px 0 0;padding-left:20px;color:#c9d1d9;font-size:13px;}',
    'li{margin-bottom:6px;}',
    '@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:0.01ms!important;transition-duration:0.01ms!important;scroll-behavior:auto!important;}}',
    '</style>',
    '</head>',
    '<body>',
    '<main class="card">',
    '<h1>Remote Web Addon Host</h1>',
    '<p>Install the Userscript in your browser\'s Userscript manager (iOS Safari Userscripts, Android Firefox Violentmonkey, or Desktop Tampermonkey).</p>',
    `<div class="meta"><span class="pill">${metaBadge}</span><span class="pill">${escapeHtmlText(addonBadge)}</span></div>`,
    `<a class="btn" href="${safeUrl}">Install ${safeName}</a>`,
    safeMeta ? `<a class="sub" href="${safeMeta}">View metadata (.meta.js)</a>` : '',
    '<ol>',
    '<li>Android Firefox (Violentmonkey) / Desktop Tampermonkey: tap the green button above to open the install confirmation dialog.</li>',
    '<li>iOS / iPadOS Safari (Userscripts app): download or save the file into your Userscripts folder, then enable it in Safari Extensions.</li>',
    '</ol>',
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/**
 * Starts an ephemeral, token-gated same-Wi-Fi LAN HTTP helper serving one-time Remote Web Userscript downloads.
 *
 * @param {Record<string, unknown> | null} [rawOptions=null]
 * @returns {Promise<Record<string, unknown>>}
 */
function startRemoteLanServer(rawOptions = null) {
  const distDir = readOwn(rawOptions, 'distDir', undefined);
  const bindHost = readOwn(rawOptions, 'bindHost', '0.0.0.0');
  const advertiseHost = readOwn(rawOptions, 'advertiseHost', null);
  const port = readOwn(rawOptions, 'port', 0);
  const ttlSec = readOwn(rawOptions, 'ttlSec', DEFAULT_TTL_SEC);
  const once = readOwn(rawOptions, 'once', false) === true;
  const token = readOwn(rawOptions, 'token', null);
  const onDownload = readOwn(rawOptions, 'onDownload', null);
  const onClose = readOwn(rawOptions, 'onClose', null);
  const assets = resolveDistAssets(distDir);
  const effectiveToken =
    typeof token === 'string' && /^[a-f0-9]{32,64}$/i.test(token)
      ? _StringToLowerCase(token)
      : crypto.randomBytes(16).toString('hex');
  const effectiveTtlSec = _NumberIsFinite(_Number(ttlSec))
    ? _MathMax(MIN_TTL_SEC, _MathMin(MAX_TTL_SEC, _MathFloor(_Number(ttlSec))))
    : DEFAULT_TTL_SEC;

  let displayHost;
  if (typeof advertiseHost === 'string' && _StringTrim(advertiseHost)) {
    displayHost = _StringTrim(advertiseHost);
  } else if (bindHost && bindHost !== '0.0.0.0' && bindHost !== '::') {
    displayHost = bindHost;
  } else {
    displayHost = pickLanIpv4Address();
  }

  const userscriptRoute = `/${effectiveToken}/${assets.userscript.fileName}`;
  const metaRoute = assets.meta ? `/${effectiveToken}/${assets.meta.fileName}` : null;
  const hostLibRoute = assets.hostLib ? `/${effectiveToken}/${assets.hostLib.fileName}` : null;
  const rootRoute = `/${effectiveToken}/`;

  const expectedTokenDigest = crypto.hash('sha256', effectiveToken, 'buffer');
  function isMatchingSessionToken(candidateToken) {
    if (typeof candidateToken !== 'string' || !candidateToken) return false;
    const candDigest = crypto.hash('sha256', candidateToken, 'buffer');
    const digestMatch = crypto.timingSafeEqual(expectedTokenDigest, candDigest);
    const a = Buffer.from(effectiveToken, 'utf8');
    const b = Buffer.from(candidateToken, 'utf8');
    return digestMatch && a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  const assetByRelName = new Map();
  assetByRelName.set(assets.userscript.fileName, {
    filePath: assets.userscript.filePath,
    contentType: 'text/javascript; charset=utf-8',
    isUserscript: true,
  });
  if (metaRoute && assets.meta) {
    assetByRelName.set(assets.meta.fileName, {
      filePath: assets.meta.filePath,
      contentType: 'text/javascript; charset=utf-8',
      isUserscript: false,
    });
  }
  if (hostLibRoute && assets.hostLib) {
    assetByRelName.set(assets.hostLib.fileName, {
      filePath: assets.hostLib.filePath,
      contentType: 'text/javascript; charset=utf-8',
      isUserscript: false,
    });
  }

  let closed = false;
  let onceConsumed = false;
  let ttlTimer = null;
  let onceTimer = null;
  let downloadCount = 0;
  let lastCallbackError = null;

  function setSecurityHeaders(res, contentType, extra = null) {
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', BASELINE_CSP);
    if (extra && typeof extra === 'object') {
      for (const [k, v] of _ObjectEntries(extra)) {
        res.setHeader(k, v);
      }
    }
  }

  const server = http.createServer((req, res) => {
    const method = String(req.method || '').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      setSecurityHeaders(res, 'text/plain; charset=utf-8');
      res.statusCode = 405;
      res.end('Method Not Allowed\n');
      return;
    }

    const rawUrl = typeof req.url === 'string' ? req.url : '/';
    // Reject encoded traversal or query-smuggling early on raw path
    if (rawUrl.includes('..') || rawUrl.includes('\\') || /%2e|%2f|%5c/i.test(rawUrl)) {
      setSecurityHeaders(res, 'text/plain; charset=utf-8');
      res.statusCode = 404;
      res.end('Not Found\n');
      return;
    }

    const pathOnly = rawUrl.split('?')[0];
    // Constant-time session token verification before dispatching any route.
    const secondSlash = pathOnly.startsWith('/') ? pathOnly.indexOf('/', 1) : -1;
    const candidateToken = secondSlash > 1 ? pathOnly.slice(1, secondSlash) : '';
    const relPath = secondSlash > 1 ? pathOnly.slice(secondSlash + 1) : null;
    if (!isMatchingSessionToken(candidateToken) || relPath === null) {
      setSecurityHeaders(res, 'text/plain; charset=utf-8');
      res.statusCode = 404;
      res.end('Not Found\n');
      return;
    }

    if (relPath === '' || relPath === 'install') {
      const html = buildInstallLandingHtml({
        userscriptUrl: userscriptRoute,
        userscriptFileName: assets.userscript.fileName,
        metaUrl: metaRoute,
        buildSha8: assets.buildSha8,
        addonCount: assets.addonCount,
      });
      setSecurityHeaders(res, 'text/html; charset=utf-8', {
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      });
      res.statusCode = 200;
      if (method === 'HEAD') res.end();
      else res.end(html);
      return;
    }

    const assetEntry = assetByRelName.get(relPath);
    if (!assetEntry) {
      setSecurityHeaders(res, 'text/plain; charset=utf-8');
      res.statusCode = 404;
      res.end('Not Found\n');
      return;
    }

    let claimedOnceSlot = false;
    if (once && method === 'GET' && assetEntry.isUserscript) {
      if (onceConsumed) {
        setSecurityHeaders(res, 'text/plain; charset=utf-8');
        res.statusCode = 410;
        res.end('Gone\n');
        return;
      }
      onceConsumed = true;
      claimedOnceSlot = true;
    }

    const releaseOnceSlotOnReadError = () => {
      if (claimedOnceSlot) {
        claimedOnceSlot = false;
        onceConsumed = false;
      }
    };

    void readFileBoundedNoFollowAsync(assetEntry.filePath, {
      maxBytes: MAX_ASSET_BYTES,
      headOnly: method === 'HEAD',
    })
      .then((readRes) => {
        if (res.writableEnded || res.destroyed) {
          releaseOnceSlotOnReadError();
          return;
        }
        const readOk = readOwn(readRes, 'ok', false) === true;
        const readStat = readOwn(readRes, 'stat', null);
        const readKind = readOwn(readRes, 'kind', null);
        const readBuf = readOwn(readRes, 'buffer', null);
        if (!readOk || !readStat || readStat.size <= 0) {
          releaseOnceSlotOnReadError();
          setSecurityHeaders(res, 'text/plain; charset=utf-8');
          const notFound =
            readKind === BOUNDED_READ_FAILURE_KINDS.ENOENT ||
            readKind === BOUNDED_READ_FAILURE_KINDS.SYMLINK ||
            readKind === BOUNDED_READ_FAILURE_KINDS.HARDLINK ||
            readKind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR ||
            readKind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE ||
            readKind === BOUNDED_READ_FAILURE_KINDS.UNSAFE_PATH ||
            (readStat && readStat.size <= 0);
          res.statusCode = notFound ? 404 : 500;
          res.end(notFound ? 'Not Found\n' : 'Internal Server Error\n');
          return;
        }

        const contentLength = method === 'HEAD' ? readStat.size : readBuf.length;
        setSecurityHeaders(res, assetEntry.contentType, {
          'Content-Length': String(contentLength),
        });
        res.statusCode = 200;

        if (method === 'GET' && assetEntry.isUserscript) {
          downloadCount += 1;
          if (typeof onDownload === 'function') {
            try {
              onDownload({ count: downloadCount, remoteAddress: req.socket ? req.socket.remoteAddress : null });
            } catch (cbErr) {
              lastCallbackError = cbErr && cbErr.message ? cbErr.message : String(cbErr);
            }
          }
          if (once) {
            res.on('finish', () => {
              if (!onceTimer && !closed) {
                onceTimer = setTimeout(() => {
                  void close('once_completed');
                }, 150);
              }
            });
          }
        }

        if (method === 'HEAD') res.end();
        else res.end(readBuf);
      })
      .catch(() => {
        releaseOnceSlotOnReadError();
        if (res.writableEnded || res.destroyed) return;
        setSecurityHeaders(res, 'text/plain; charset=utf-8');
        res.statusCode = 500;
        res.end('Internal Server Error\n');
      });
  });

  server.headersTimeout = 10000;
  server.requestTimeout = 15000;
  let closePromise = null;

  function close(reason = 'manual') {
    if (closePromise) return closePromise;
    closed = true;
    if (ttlTimer) {
      clearTimeout(ttlTimer);
      ttlTimer = null;
    }
    if (onceTimer) {
      clearTimeout(onceTimer);
      onceTimer = null;
    }
    closePromise = new Promise((resolve) => {
      let forceTimer = null;
      const clearForceTimer = () => {
        if (forceTimer) {
          clearTimeout(forceTimer);
          forceTimer = null;
        }
      };
      try {
        server.close((closeErr) => {
          clearForceTimer();
          if (typeof onClose === 'function') {
            try {
              onClose({ reason, downloadCount });
            } catch (cbErr) {
              lastCallbackError = cbErr && cbErr.message ? cbErr.message : String(cbErr);
            }
          }
          if (closeErr) {
            resolve({
              ok: false,
              reason,
              downloadCount,
              error: closeErr && closeErr.message ? closeErr.message : String(closeErr),
            });
            return;
          }
          resolve({ ok: true, reason, downloadCount });
        });
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
        if (typeof server.closeAllConnections === 'function') {
          forceTimer = setTimeout(() => {
            forceTimer = null;
            server.closeAllConnections();
          }, 250);
          if (typeof forceTimer.unref === 'function') forceTimer.unref();
        }
      } catch (err) {
        clearForceTimer();
        resolve({
          ok: false,
          reason,
          downloadCount,
          error: err && err.message ? err.message : String(err),
        });
      }
    });
    return closePromise;
  }

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bindHost, () => {
      server.removeListener('error', reject);
      try {
        const addr = server.address();
        const actualPort = addr && typeof addr === 'object' ? addr.port : port;
        const baseOrigin = `http://${formatHostForUrl(displayHost)}:${actualPort}`;
        const installUrl = `${baseOrigin}${rootRoute}`;
        const userscriptUrl = `${baseOrigin}${userscriptRoute}`;
        const metaUrl = metaRoute ? `${baseOrigin}${metaRoute}` : null;
        const hostLibUrl = hostLibRoute ? `${baseOrigin}${hostLibRoute}` : null;
        const qrAscii = renderQrAscii(userscriptUrl, { quietZone: 4 });

        ttlTimer = setTimeout(() => {
          void close('ttl_expired');
        }, effectiveTtlSec * 1000);

        resolve(
          _ObjectFreeze({
            ok: true,
            bindHost,
            advertiseHost: displayHost,
            port: actualPort,
            token: effectiveToken,
            ttlSec: effectiveTtlSec,
            once: _Boolean(once),
            installUrl,
            userscriptUrl,
            metaUrl,
            hostLibUrl,
            userscriptFileName: assets.userscript.fileName,
            buildSha8: assets.buildSha8,
            addonCount: assets.addonCount,
            qrAscii,
            getDownloadCount: () => downloadCount,
            getLastCallbackError: () => lastCallbackError,
            isClosed: () => closed,
            close,
          })
        );
      } catch (setupErr) {
        void close('startup_failed').then(
          () => reject(setupErr),
          () => reject(setupErr)
        );
      }
    });
  });
}

module.exports = {
  DEFAULT_TTL_SEC,
  pickLanIpv4Address,
  resolveDistAssets,
  startRemoteLanServer,
};
