'use strict';
const fs = require('node:fs');
const path = require('node:path');
const PUBLIC_HYGIENE_FORBIDDEN_RE = /\b(?:(?:SEC|sec)-(?:\d+|REG)|SEC-(?!FETCH\b|CH\b|WEBSOCKET\b|GPC\b|PURPOSE\b)[A-Z][A-Z0-9]*|[Ww][Aa][Vv][Ee]\s*\d+(?=\b|[A-Z_]|$)|R\d+(?:-(?:BLK|SEC|NB|F)\d+)?|W\d+-\d+|BLK-\d+|NB-\d+|D-R\d+-\d+|D-\d{4}|TC-D\d{4}|I-\d{4}|i0\d{3}|P[1-5]-F\d+|S-\d{4}|T-\d{4})\b|\b(?:[Ss][Oo][Nn][Aa][Rr]|[Ss][Oo][Nn][Aa][Rr][Qq][Uu][Bb][Ee])\.[a-zA-Z0-9-]+\.(?:dev|internal|local|lan)\b/;
function scanPublicHygiene(text, label = '<input>') {
  const violations = [];
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const m = PUBLIC_HYGIENE_FORBIDDEN_RE.exec(lines[i]);
    if (m) violations.push({ label, line: i + 1, match: m[0] });
  }
  return violations;
}
function buildRendererKernelBundleSource() {
  return fs.readFileSync(path.join(__dirname, '..', 'renderer', 'remote-kernel-bundle.cjs'), 'utf8');
}
module.exports = { PUBLIC_HYGIENE_FORBIDDEN_RE, scanPublicHygiene, buildRendererKernelBundleSource };
