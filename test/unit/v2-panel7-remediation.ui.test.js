'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, validateSafeCssText, scopeCssToOwner } = require('./v2-panel7-remediation.helpers');
veridgerKind('UI');

test('TC-V2-008b: closes all 4 owner-CSS isolation bypasses', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0010', () => {
  // (a) Backslash escape inside @-rule (@\media)
  const r1 = validateSafeCssText('@\\media all { body { display: none !important; } }', { scope: 'owner' });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'ERR_FORBIDDEN_CSS_AT_RULE');

  // (b) @layer statement prelude followed by body selector
  const cssLayer = '@layer a; body { display: none !important; }';
  assert.equal(validateSafeCssText(cssLayer, { scope: 'owner' }).ok, true);
  const scopedLayer = scopeCssToOwner(cssLayer, 'evil');
  assert.match(scopedLayer, /^@layer a;\s*\[data-addon-host-owner="evil"\]\s*\{/);
  assert.equal(/\bbody\b/.test(scopedLayer), false, 'body must be rewritten to ownerPrefix');

  // (c) Nested parentheses inside :has(...)
  const r3 = validateSafeCssText(
    '[data-addon-host-owner="evil"] { html:has(:is(head) &) body { display: none !important; } }',
    { scope: 'owner' }
  );
  assert.equal(r3.ok, false);
  assert.equal(r3.reason, 'ERR_FORBIDDEN_CSS_NESTING');

  // (d) CSS string line continuation splitting javascript:
  const r4 = validateSafeCssText('.a { background: url("java\\\nscript:alert(1)"); }', { scope: 'owner' });
  assert.equal(r4.ok, false);
  assert.equal(r4.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');

  // (e) Audit F1a: CSS Syntax L3 Form Feed (\f, U+000C) bad-string token bypass
  const r5 = validateSafeCssText('.a { content: "\f} body { display: none !important; } /*"; }', { scope: 'owner' });
  assert.equal(r5.ok, false);
  assert.equal(r5.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');

  // (f) Audit F1b: :is(&) ~ * sibling combinator escape in Light DOM
  const r6 = validateSafeCssText('[data-addon-host-owner="evil"] { :is(&) ~ * { color: red; } }', { scope: 'owner' });
  assert.equal(r6.ok, false);
  assert.equal(r6.reason, 'ERR_FORBIDDEN_CSS_NESTING');

  // Unquoted <bad-url-token> quote desynchronization (raw, single-space hex, CRLF hex) + global @import CRLF hex
  const r7 = validateSafeCssText('.a { background: url(x") } body { display: none !important; } /* "); }', { scope: 'owner' });
  assert.equal(r7.ok, false);
  assert.equal(r7.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const r7Esc = validateSafeCssText('.a { background: \\75 rl(x") } body { display: none !important; } /* "); }', { scope: 'owner' });
  assert.equal(r7Esc.ok, false);
  assert.equal(r7Esc.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const r7Crlf = validateSafeCssText('.a { background: \\75\r\nrl(x") } body { background: red !important; } /* "); }', { scope: 'owner' });
  assert.equal(r7Crlf.ok, false);
  assert.equal(r7Crlf.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const r7GlobalImportCrlf = validateSafeCssText('@\\69\r\nmport url("https://evil.example/x.css");', { scope: 'global' });
  assert.equal(r7GlobalImportCrlf.ok, false);
  assert.equal(r7GlobalImportCrlf.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');

  // Unquoted backslash-quote (`\"`) scanner quote desynchronization
  const r8a = validateSafeCssText('.a { x: \\"; } body { background: red !important; } /* "; }', { scope: 'owner' });
  assert.equal(r8a.ok, false);
  assert.equal(r8a.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const r8b = validateSafeCssText('.a { x: \\"; } body { background: red !important; } /* "; */', { scope: 'owner' });
  assert.equal(r8b.ok, false);
  assert.equal(r8b.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');

  // Comment-stripping uses space (' '), NEVER coalescing `//**/*` into a live `/*` comment
  const f8Css = '.a { x: //**/* "*/ } body { background: rgb(255, 0, 0) !important; } /* "; }';
  const scopedComment = scopeCssToOwner(f8Css, 'evil');
  assert.equal(scopedComment.includes('/ * "*/'), true, 'comment strip must insert space so //**/* becomes / *, never /*');
  assert.equal(/^\[data-addon-host-owner="evil"\]\s+\.a\s*\{\s*x:\s*\/ \* "\*\/ \}/.test(scopedComment), true);

  // Unquoted hex-escaped quote (`\22` / `\27`) + `\75 rl(x")` bad-url-token desync
  const rF9a = validateSafeCssText('.a { x: \\22 ; } .b { background: \\75 rl(x") } body { background: rgb(255, 0, 0) !important; } /* "); }', { scope: 'owner' });
  assert.equal(rF9a.ok, false);
  assert.equal(rF9a.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const rF9b = validateSafeCssText(".a { x: \\27 ; } .b { background: \\75\r\nrl(x') } body { background: rgb(255, 0, 0) !important; } /* '); }", { scope: 'owner' });
  assert.equal(rF9b.ok, false);
  assert.equal(rF9b.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');

  // Unquoted `url(http://x/*)` comment desync hiding escaped dangerous constructs in `scope: 'global'`
  const rF10a = validateSafeCssText('.a { background: url(http://x/*); } .b { background: url("\\6a avascript:alert(1)"); } /* */); }', { scope: 'global' });
  assert.equal(rF10a.ok, false);
  const rF10b = validateSafeCssText('.a { background: \\75 rl(http://x/*); } .b { x: \\65 xpression(1); } /* */); }', { scope: 'global' });
  assert.equal(rF10b.ok, false);

  // Functional pseudo-class comma sibling escape (`:is(*, .x) ~ *`) + paren-safe scoping
  for (const sibPayload of [
    '[data-addon-host-owner="evil"]:is(*, .x) ~ #victim { background: red !important; }',
    'body:is(*, .x) ~ * { background: red !important; }',
    'html:where(.a, .b) + div { display: none; }',
  ]) {
    const rSib = validateSafeCssText(sibPayload, { scope: 'owner' });
    assert.equal(rSib.ok, false, `Expected sibling escape rejection for: ${sibPayload}`);
    assert.equal(rSib.reason, 'ERR_FORBIDDEN_CSS_SELECTOR');
  }
  assert.equal(
    scopeCssToOwner(':is(.a, .b) { color: blue; }', 'evil'),
    '[data-addon-host-owner="evil"] :is(.a, .b) { color: blue; }'
  );

  // CSS Nesting Level 1 implicit-& relative sibling combinators & nested @media inside rule
  for (const nestedPayload of [
    'body { ~ * { display: none !important; } }',
    '[data-addon-host-owner="evil"] { + * { display: none !important; } }',
    'body { @media all { ~ * { display: none !important; } } }',
    '@media all { body { .a, ~ * { color: red; } } }',
  ]) {
    const rNested = validateSafeCssText(nestedPayload, { scope: 'owner' });
    assert.equal(rNested.ok, false, `Expected nesting bypass rejection for: ${nestedPayload}`);
    assert.equal(rNested.reason, 'ERR_FORBIDDEN_CSS_NESTING');
  }

  // Full LIFO {}/()/[] block stack & paren/bracket-aware top-level char/brace scanning
  // 1) Forgiving `:is(...)` / `:where(...)` with inner `;` MUST stay fully prefixed under ownerPrefix
  assert.equal(
    scopeCssToOwner(':is(body, a;) { background: rgb(255, 0, 0) !important; }', 'evil'),
    '[data-addon-host-owner="evil"] :is(body, a;) { background: rgb(255, 0, 0) !important; }'
  );
  assert.equal(
    scopeCssToOwner(':where(*, [x=;]) { display: none !important; }', 'evil'),
    '[data-addon-host-owner="evil"] :where(*, [x=;]) { display: none !important; }'
  );
  assert.equal(
    scopeCssToOwner('@media all { :is(body, a;) { background: rgb(255, 0, 0) !important; } }', 'evil'),
    '@media all {[data-addon-host-owner="evil"] :is(body, a;) { background: rgb(255, 0, 0) !important; } }'
  );
  // 2) Sibling-combinator bypass via `{x}` or `;` inside `:is(...)` MUST be rejected
  for (const nestedSib of [
    '[data-addon-host-owner="evil"]:is(*, a{x}) ~ * { background: rgb(255, 0, 0) !important; }',
    'body:is(*, a{x}) ~ * { background: rgb(255, 0, 0) !important; }',
    '[data-addon-host-owner="evil"]:is(a;, *) ~ * { background: rgb(255, 0, 0) !important; }',
  ]) {
    const rNestedSib = validateSafeCssText(nestedSib, { scope: 'owner' });
    assert.equal(rNestedSib.ok, false, `Expected sibling escape rejection for: ${nestedSib}`);
    assert.equal(rNestedSib.reason, 'ERR_FORBIDDEN_CSS_SELECTOR');
  }
  // 3) Unbalanced/mismatched ()/[] and unquoted CDO/CDC tokens MUST be rejected
  for (const badSyntax of [
    '.a { width: calc((100% - 20px); }',
    ':is(body, [x=1) { color: red; }',
    '.a { content: "ok"; width: [10px); }',
    '<!-- body { color: red; }',
    'body { color: red; } -->',
  ]) {
    const rBad = validateSafeCssText(badSyntax, { scope: 'owner' });
    assert.equal(rBad.ok, false, `Expected syntax rejection for: ${badSyntax}`);
    assert.equal(rBad.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  }
  // 4) REG: Hyphenated custom element tag starting with body- is NOT mangled into ownerPrefix
  assert.equal(
    scopeCssToOwner('body-panel { color: green; }', 'evil'),
    '[data-addon-host-owner="evil"] body-panel { color: green; }'
  );

  // Valid @media, @keyframes, nested calc(), :is(), and quoted ";"/brace in content remain allowed; data URLs are blocked
  assert.equal(
    validateSafeCssText('@media (max-width: 600px) { .btn { content: "{;"; width: calc((100% - 20px) / 2); } }', { scope: 'owner' }).ok,
    true
  );
  const dataUrlRes = validateSafeCssText('.btn { background: url(data:image/png;base64,AAAA); }', { scope: 'owner' });
  assert.equal(dataUrlRes.ok, false);
  assert.equal(dataUrlRes.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');
  assert.equal(
    validateSafeCssText('@keyframes fade { from { opacity: 0; } to { opacity: 1; } }', { scope: 'owner' }).ok,
    true
  );
}));
