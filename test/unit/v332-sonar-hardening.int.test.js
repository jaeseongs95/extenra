'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, validateSafeCssText } = require('./v332-sonar-hardening.helpers');
veridgerKind('INT');

test('TC-V332-SONAR-01: style-manager linear regexes, NUL replacement, hex parseInt, and unquoted url() lexer branches', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0002', () => {
  // NUL char preprocessing + valid owner CSS
  assert.equal(validateSafeCssText('.ok { content: "a\0b"; }', { scope: 'owner' }).ok, true);

  // Unquoted url(...) lexer branches: comment, quoted string with escape, outside backslash, quoted url, valid/invalid unquoted url
  assert.equal(
    validateSafeCssText(
      '/* block comment */ .a\\-b { content: "hi \\"quote\\""; background: url("#local-grad"); }',
      { scope: 'owner' }
    ).ok,
    true
  );
  const quotedExtUrl = validateSafeCssText('.a { background: url("https://example.com/a.png"); }', { scope: 'owner' });
  assert.equal(quotedExtUrl.ok, false);
  assert.equal(quotedExtUrl.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');
  const unquotedExtUrl = validateSafeCssText('.a { background: url(https://example.com/a.png   ); }', { scope: 'owner' });
  assert.equal(unquotedExtUrl.ok, false);
  assert.equal(unquotedExtUrl.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');
  assert.equal(
    validateSafeCssText('.a { background: url(#local-clip   ); }', { scope: 'owner' }).ok,
    true
  );
  assert.equal(
    validateSafeCssText('.a { background: url(foo bar); }', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a { background: url(unclosed', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a { background: url(foo/*bar*/); }', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a { background: url(   ', { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('.a { content: "\\61\\62"; }', { scope: 'owner' }).ok,
    true
  );

  // Backtracking-free @-escape and & sibling checks
  assert.equal(
    validateSafeCssText(`${'@'.repeat(500)}x { color: red; }`, { scope: 'owner' }).ok,
    false
  );
  assert.equal(
    validateSafeCssText('@\\media screen { .x { color: red; } }', { scope: 'owner' }).reason,
    'ERR_FORBIDDEN_CSS_AT_RULE'
  );
  assert.equal(
    validateSafeCssText('.x { & + .y { color: red; } }', { scope: 'owner' }).reason,
    'ERR_FORBIDDEN_CSS_NESTING'
  );
  assert.equal(
    validateSafeCssText(`.x { ${'&'.repeat(300)} .y { color: red; } }`, { scope: 'owner' }).reason,
    'ERR_FORBIDDEN_CSS_NESTING'
  );
}));
