'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  REDACTED_MARKER,
  redactSensitiveText,
  sanitizeDownloadFilename,
  createBrowserIo,
  createFakeDom,
} = require('./v35-framework-apis.helpers');
veridgerKind('SEC');

test('TC-V35-01: security-redactor and browser-io cover redaction, clipboard, external links, exportText, and importText', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0048', async () => {
  assert.equal(REDACTED_MARKER, '[REDACTED]');
  assert.equal(redactSensitiveText(null), '');
  assert.equal(redactSensitiveText(undefined), '');

  const redactionCases = [
    ['Bearer secretToken_1234', /Bearer \[REDACTED\]/],
    ['Basic dXNlcjpwYXNz', /Basic \[REDACTED\]/],
    ['Authorization: tok_abc\nx-api-key: key_xyz', /Authorization: \[REDACTED\][\s\S]*x-api-key: \[REDACTED\]/i],
    ['https://alice:hunter2@api.example.com/v1?api_key=k1&ok=1', /https:\/\/\[REDACTED\]:\[REDACTED\]@api\.example\.com\/v1\?api_key=\[REDACTED\]&ok=1/],
    ['https://example.com/cb%3Faccess_token%3Dtok999%26x=1', /access_token=\[REDACTED\]/],
    ['jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig_123456', /jwt=\[REDACTED\]/],
    ['keys sk-1234567890abcdef AIzaSyDummyKey123456789012 ghp_12345678901234567890 xoxb-123456-abcdef', /^keys \[REDACTED\] \[REDACTED\] \[REDACTED\] \[REDACTED\]$/],
  ];
  for (const [input, pattern] of redactionCases) {
    assert.match(redactSensitiveText(input), pattern);
  }
  assert.equal(redactSensitiveText('a'.repeat(70000)).length, 65536);

  assert.equal(sanitizeDownloadFilename('  ../my:file?.json  '), '_my_file_.json');
  assert.equal(sanitizeDownloadFilename(''), 'export.json');

  // Direct browser-io fallback/error coverage
  const fake = createFakeDom();
  const { doc, win } = fake;
  try {
    const openedUrls = [];
  win.open = (u) => {
    openedUrls.push(u);
  };
  let clipData = null;
  let clipThrow = false;
  win.navigator = {
    clipboard: {
      writeText: async (t) => {
        if (clipThrow) throw new Error('CLIP_ERR');
        clipData = t;
      },
    },
  };
  const revoked = [];
  win.Blob = class FakeBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts && opts.type;
    }
  };
  win.URL = {
    createObjectURL: () => 'blob:mock-1',
    revokeObjectURL: (u) => revoked.push(u),
  };

  const bioFallback = createBrowserIo(doc, win);
  assert.equal((await bioFallback.writeClipboardText(123)).reason, 'ERR_INVALID_CLIPBOARD_TEXT');
  assert.equal((await bioFallback.writeClipboardText('a'.repeat(300000))).reason, 'ERR_CLIPBOARD_TEXT_TOO_LARGE');
  assert.equal((await bioFallback.writeClipboardText('hello')).ok, true);
  assert.equal(clipData, 'hello');
  clipThrow = true;
  assert.equal((await bioFallback.writeClipboardText('fail')).reason, 'ERR_CLIPBOARD_WRITE_FAILED');

  assert.equal((await bioFallback.openExternal('not-a-url')).reason, 'ERR_INVALID_EXTERNAL_URL');
  assert.equal((await bioFallback.openExternal('http://example.com')).reason, 'ERR_INVALID_EXTERNAL_URL');
  assert.equal((await bioFallback.openExternal('https://user:pass@example.com')).reason, 'ERR_INVALID_EXTERNAL_URL');
  assert.equal((await bioFallback.openExternal('https://example.com/docs')).ok, true);
  assert.deepEqual(openedUrls, ['https://example.com/docs']);

  assert.equal((await bioFallback.exportText({ content: 42 })).reason, 'ERR_INVALID_FILE_CONTENT');
  assert.equal((await bioFallback.exportText({ content: 'x'.repeat(2100000) })).reason, 'ERR_FILE_TOO_LARGE');
  const expOk = await bioFallback.exportText({ filename: 'cfg.json', content: '{"a":1}' });
  assert.equal(expOk.ok, true);
  assert.equal(expOk.filename, 'cfg.json');
  assert.deepEqual(revoked, []);
  const revokeDeadline = Date.now() + 2500;
  while (revoked.length === 0 && Date.now() < revokeDeadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.deepEqual(revoked, ['blob:mock-1']);

  // importText cancel, oversize, FileReader fallback, file.text(), read error
  const origCreateEl = doc.createElement.bind(doc);
  let nextInputBehavior = 'cancel';
  doc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (tag === 'input') {
      el.click = () => {
        if (nextInputBehavior === 'cancel') {
          el.dispatchEvent({ type: 'cancel' });
        } else if (nextInputBehavior === 'empty') {
          el.files = [];
          el.dispatchEvent({ type: 'change' });
        } else if (nextInputBehavior === 'big') {
          el.files = [{ name: 'big.json', size: 4096 }];
          el.dispatchEvent({ type: 'change' });
        } else if (nextInputBehavior === 'text-ok') {
          el.files = [{ name: 'good.json', size: 7, text: async () => '{"k":1}' }];
          el.dispatchEvent({ type: 'change' });
        } else if (nextInputBehavior === 'reader-ok') {
          el.files = [{ name: 'reader.txt', size: 4 }];
          el.dispatchEvent({ type: 'change' });
        } else if (nextInputBehavior === 'reader-err') {
          el.files = [{ name: 'err.txt', size: 4 }];
          el.dispatchEvent({ type: 'change' });
        }
      };
    }
    return el;
  };
  win.FileReader = class FakeReader {
    readAsText() {
      if (nextInputBehavior === 'reader-err') {
        this.onerror && this.onerror();
      } else {
        this.result = 'abcd';
        this.onload && this.onload();
      }
    }
  };

  for (const [mode, expectedOk, expectedReason] of [
    ['cancel', false, 'ERR_FILE_IMPORT_CANCELLED'],
    ['empty', false, 'ERR_FILE_IMPORT_CANCELLED'],
    ['big', false, 'ERR_FILE_TOO_LARGE'],
    ['text-ok', true, null],
    ['reader-ok', true, null],
    ['reader-err', false, 'ERR_FILE_READ_FAILED'],
  ]) {
    nextInputBehavior = mode;
    const res = await bioFallback.importText({ maxBytes: 1024 });
    assert.equal(res.ok, expectedOk, `mode=${mode}`);
    assert.equal(res.reason, expectedReason, `mode=${mode}`);
  }

  // hostBridge routing + exportText throw + importText missing FileReader / post-read oversize
  let hbThrow = false;
  const bioHost = createBrowserIo(doc, win, {
    hostBridge: {
      writeClipboardText: async (t) => {
        if (hbThrow) throw new Error('HB_CLIP');
        return { ok: true, len: t.length };
      },
      openExternal: async (u) => {
        if (hbThrow) throw new Error('HB_OPEN');
        return { ok: true, u };
      },
    },
  });
  assert.equal((await bioHost.writeClipboardText('hb')).ok, true);
  assert.equal((await bioHost.openExternal('https://example.com')).ok, true);
  hbThrow = true;
  assert.equal((await bioHost.writeClipboardText('hb')).reason, 'ERR_CLIPBOARD_WRITE_FAILED');
  assert.equal((await bioHost.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_FAILED');

  win.FileReader = null;
  nextInputBehavior = 'reader-ok';
  assert.equal((await bioFallback.importText()).reason, 'ERR_FILE_READ_FAILED');

  // exportText anchor click throw, openExternal win.open throw, importText post-read UTF-8 limit & unavailable click
  win.open = () => {
    throw new Error('OPEN_THROW');
  };
  assert.equal((await bioFallback.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_FAILED');
  doc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (tag === 'a') {
      el.click = () => {
        throw new Error('CLICK_THROW');
      };
    } else if (tag === 'input') {
      el.click =
        nextInputBehavior === 'no-click'
          ? null
          : () => {
              el.files = [{ name: 'utf8big.txt', size: 100, text: async () => '한'.repeat(600) }];
              el.dispatchEvent({ type: 'change' });
            };
    }
    return el;
  };
  assert.equal((await bioFallback.exportText({ content: 'ok' })).reason, 'ERR_FILE_EXPORT_FAILED');
  nextInputBehavior = 'utf8-over';
  assert.equal((await bioFallback.importText({ maxBytes: 1024 })).reason, 'ERR_FILE_TOO_LARGE');
  nextInputBehavior = 'no-click';
  assert.equal((await bioFallback.importText()).reason, 'ERR_FILE_IMPORT_UNAVAILABLE');

  // Unavailable branches
  const bioNoDom = createBrowserIo(null, {});
  assert.equal((await bioNoDom.writeClipboardText('x')).reason, 'ERR_CLIPBOARD_UNAVAILABLE');
  assert.equal((await bioNoDom.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_UNAVAILABLE');
  assert.equal((await bioNoDom.exportText({ content: '{}' })).reason, 'ERR_FILE_EXPORT_UNAVAILABLE');
  assert.equal((await bioNoDom.importText()).reason, 'ERR_FILE_IMPORT_UNAVAILABLE');
  } finally {
    fake.dispose();
  }
}));
