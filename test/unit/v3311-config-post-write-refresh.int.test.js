'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  validatePostWriteRpcSpec,
  ANTIGRAVITY_HOST_PROFILE,
  buildHostLoaderScriptSource,
  makeTempDir,
} = require('./v3311-config-post-write-refresh.helpers');
veridgerKind('INT');

test('TC-V3311-05: ANTIGRAVITY_HOST_PROFILE declares valid postWriteRpc for antigravity:mcp-config and survives loader shim build', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0001', () => {
  const scopes = ANTIGRAVITY_HOST_PROFILE.resolveConfigScopes({});
  const mcpScope = scopes['antigravity:mcp-config'];
  assert.ok(mcpScope && mcpScope.postWriteRpc, 'antigravity:mcp-config must declare postWriteRpc');
  const validated = validatePostWriteRpcSpec(mcpScope.postWriteRpc);
  assert.ok(validated, 'antigravity:mcp-config postWriteRpc must pass spec validator');
  assert.equal(validated.protocol, 'https:');
  assert.equal(validated.hostname, '127.0.0.1');
  assert.equal(validated.rpcPath, '/exa.language_server_pb.LanguageServerService/RefreshMcpServers');
  assert.deepEqual(validated.body, { shallow: false });
  assert.equal(validated.allowSelfSignedLoopback, true);

  // Confirm shim builder serializes postWriteRpc cleanly with zero functions
  const tmpDir = makeTempDir('extenra-v3311-shim-');
  try {
    const paths = ANTIGRAVITY_HOST_PROFILE.resolvePaths({ USERPROFILE: tmpDir, LOCALAPPDATA: tmpDir });
    const shimSrc = buildHostLoaderScriptSource(paths, ANTIGRAVITY_HOST_PROFILE, {
      hostVersion: '3.3.11',
      buildSha8: '01234567',
      runtimeEntryDir: path.join(paths.RUNTIME_DIR, '01234567'),
    });
    assert.ok(shimSrc.includes('RefreshMcpServers'), 'loader shim must serialize postWriteRpc.rpcPath');
    assert.ok(shimSrc.includes('x-codeium-csrf-token'), 'loader shim must serialize postWriteRpc.csrfHeader');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
