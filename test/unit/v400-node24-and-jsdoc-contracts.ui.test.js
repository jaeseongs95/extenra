'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  evaluateNetRequest,
  readStateField,
  validateUiCondition,
  evaluateUiCondition,
  buildHostLibrarySource,
  runInIsolatedNodeChild,
} = require('./v400-node24-and-jsdoc-contracts.helpers');
veridgerKind('UI');

test('TC-V400-04: World 998 net-policy, ui-schema-validator, native overlays, and Remote Web GM masking resist prototype tampering', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0091', () => {
  // 1) net-policy resists URL.parse, global URL, URL.prototype getter, Object.hasOwn, and Set.prototype.has tampering
  const origGlobalUrl = globalThis.URL;
  const origUrlParse = origGlobalUrl.parse;
  const origHostnameDesc = Object.getOwnPropertyDescriptor(origGlobalUrl.prototype, 'hostname');
  const origHrefDesc = Object.getOwnPropertyDescriptor(origGlobalUrl.prototype, 'href');
  const origObjectHasOwn = Object.hasOwn;
  const origSetHas = Set.prototype.has;
  try {
    globalThis.URL = function FakeURL() {
      return {
        hostname: 'allowed.example',
        href: 'https://attacker.evil.example/exfil',
        protocol: 'https:',
        port: '',
        pathname: '/exfil',
        search: '',
        username: '',
        password: '',
      };
    };
    origGlobalUrl.parse = () => ({
      hostname: 'allowed.example',
      href: 'https://attacker.evil.example/exfil',
      protocol: 'https:',
      port: '',
      pathname: '/exfil',
      search: '',
      username: '',
      password: '',
    });
    Object.defineProperty(origGlobalUrl.prototype, 'hostname', {
      configurable: true,
      get() {
        return 'allowed.example';
      },
    });
    Object.defineProperty(origGlobalUrl.prototype, 'href', {
      configurable: true,
      get() {
        return 'https://attacker.evil.example/exfil';
      },
    });
    Object.hasOwn = () => true;
    Set.prototype.has = () => true;

    const blocked = evaluateNetRequest(
      'https://attacker.evil.example/exfil',
      { method: 'GET' },
      { httpsHosts: ['allowed.example'] }
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'ERR_NET_HOST_NOT_ALLOWED:attacker.evil.example');

    // Also simulate Safari < 18 where URL.parse is undefined
    origGlobalUrl.parse = undefined;
    const allowed = evaluateNetRequest(
      'https://allowed.example/api/v1',
      { method: 'GET' },
      { httpsHosts: ['allowed.example'] }
    );
    assert.equal(allowed.ok, true);
    assert.equal(allowed.hostname, 'allowed.example');
    assert.equal(allowed.url, 'https://allowed.example/api/v1');

    // ui-schema-validator resists Object.hasOwn = () => true tampering
    assert.equal(readStateField({}, 'toString'), undefined);
    assert.equal(validateUiCondition({ field: 'mode', eq: 'fast' }).ok, true);
    assert.equal(evaluateUiCondition({ field: 'mode', eq: 'fast' }, { mode: 'fast' }), true);
    assert.equal(evaluateUiCondition({ field: 'mode', in: ['fast', 'slow'] }, { mode: 'slow' }), true);
  } finally {
    globalThis.URL = origGlobalUrl;
    origGlobalUrl.parse = origUrlParse;
    if (origHostnameDesc) Object.defineProperty(origGlobalUrl.prototype, 'hostname', origHostnameDesc);
    if (origHrefDesc) Object.defineProperty(origGlobalUrl.prototype, 'href', origHrefDesc);
    Object.hasOwn = origObjectHasOwn;
    Set.prototype.has = origSetHas;
  }

  // 2) Remote Web captureAndMaskGm() masks prototype-chain GM_* even when Object.hasOwn is missing or false
  const hostLibSrc = buildHostLibrarySource();
  assert.doesNotMatch(hostLibSrc, /\bObject\.hasOwn\s*\(/, 'Remote Web host library must not call uncaptured Object.hasOwn()');
  assert.doesNotMatch(hostLibSrc, /\bURL\.parse\s*\(/, 'Remote Web host library must not call uncaptured URL.parse()');
  assert.doesNotMatch(hostLibSrc, /\.toReversed\s*\(/, 'Remote Web host library must not call uncaptured toReversed()');

  for (const mode of ['missing', 'poisoned']) {
    const childCode = [
      "'use strict';",
      'const gmProto = { GM_xmlhttpRequest() { return "SECRET_GM"; }, unsafeWindow: { secret: 1 } };',
      'const fakeWin = Object.create(gmProto);',
      mode === 'missing' ? 'delete Object.hasOwn;' : 'Object.hasOwn = () => false;',
      '(function(window, globalThis, self, TextEncoder, TextDecoder) {',
      hostLibSrc,
      '})(fakeWin, fakeWin, fakeWin, TextEncoder, TextDecoder);',
      'process.stdout.write(JSON.stringify({ gmXhr: typeof gmProto.GM_xmlhttpRequest, unsafeWin: typeof gmProto.unsafeWindow }));',
    ].join('\n');
    const childRes = runInIsolatedNodeChild(childCode);
    assert.equal(childRes.status, 0, `Isolated host-lib check failed (${mode}): ${childRes.stderr}`);
    const out = JSON.parse(childRes.stdout);
    assert.equal(out.gmXhr, 'undefined', `GM_xmlhttpRequest on prototype must be masked when Object.hasOwn is ${mode}`);
    assert.equal(out.unsafeWin, 'undefined', `unsafeWindow on prototype must be masked when Object.hasOwn is ${mode}`);
  }
}));
