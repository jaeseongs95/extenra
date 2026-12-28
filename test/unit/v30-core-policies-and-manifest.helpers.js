'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const { spawnSync } = require('node:child_process');

const os = require('node:os');

const path = require('node:path');

const { validateAddonManifest } = require('../../src/core/manifest-validator');

const {
  isPublicFqdnHost,
  isPrivateOrReservedIp,
  validateNetPermissions,
  sanitizeNetHeaders,
  evaluateNetRequest,
} = require('../../src/core/net-policy');

const {
  ALLOWED_UI_NODE_TYPES,
  validateUiTree,
  evaluateUiCondition,
} = require('../../src/core/ui-schema-validator');

const {
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
} = require('../../src/core/service-bus-policy');

const { scanSolidZero } = require('../../scripts/check-solid-zero');

const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

module.exports = {
  assert,
  fs,
  spawnSync,
  os,
  path,
  validateAddonManifest,
  isPublicFqdnHost,
  isPrivateOrReservedIp,
  validateNetPermissions,
  sanitizeNetHeaders,
  evaluateNetRequest,
  ALLOWED_UI_NODE_TYPES,
  validateUiTree,
  evaluateUiCondition,
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
  scanSolidZero,
  buildHostLoaderScriptSource,
  ANTIGRAVITY_HOST_PROFILE,
};
