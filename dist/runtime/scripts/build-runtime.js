'use strict';
const fs = require('node:fs');
const path = require('node:path');
const PUBLIC_HYGIENE_FORBIDDEN_RE = /\b(?:(?:SEC|sec)-(?:\d+|REG)|SEC-(?!FETCH\b|CH\b|WEBSOCKET\b|GPC\b|PURPOSE\b)[A-Z][A-Z0-9]*|[Ww][Aa][Vv][Ee]\s*\d+(?=\b|[A-Z_]|$)|[Rr]\d+(?:-(?:[Bb][Ll][Kk]|[Ss][Ee][Cc]|[Nn][Bb]|[Ff])\d+)?|[Ss]\d+[A-Za-z]?-[Ff]\d+|W\d+-\d+|BLK-\d+|NB-\d+|D-R\d+-\d+|D-\d{4}|TC-D\d{4}|[Ii]-\d{4}|i0\d{3}|P[1-5]-F\d+|[Ss]-\d{4}|[Tt]-\d{4}|(?:[Vv][Ee][Rr]|[Tt][Rr])-\d+|[A-Z][A-Z0-9_]{6,}-ADR-\d+)\b|\b(?:[Ss][Oo][Nn][Aa][Rr]|[Ss][Oo][Nn][Aa][Rr][Qq][Uu][Bb][Ee]|[Nn][Ee][Xx][Uu][Ss])\.[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:dev|internal|local|lan|corp|home|arpa)\b/;
function scanPublicHygiene(text, label = '<input>') {
  const violations = [];
  const lines = String(text || '').split(/\r?\n/);
  const globalFlags = PUBLIC_HYGIENE_FORBIDDEN_RE.flags.includes('g') ? PUBLIC_HYGIENE_FORBIDDEN_RE.flags : `${PUBLIC_HYGIENE_FORBIDDEN_RE.flags}g`;
  for (let i = 0; i < lines.length; i += 1) {
    const scanRe = new RegExp(PUBLIC_HYGIENE_FORBIDDEN_RE.source, globalFlags);
    let m;
    while ((m = scanRe.exec(lines[i])) !== null) {
      violations.push({ label, line: i + 1, match: m[0] });
      if (m[0].length === 0) scanRe.lastIndex += 1;
    }
  }
  return violations;
}
function buildRendererKernelBundleSource() {
  return fs.readFileSync(path.join(__dirname, '..', 'renderer', 'remote-kernel-bundle.cjs'), 'utf8');
}
module.exports = { PUBLIC_HYGIENE_FORBIDDEN_RE, scanPublicHygiene, buildRendererKernelBundleSource };
