'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { EventEmitter } = require('node:events');

const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');

const {
  readSettingsFileSnapshot,
  writeSettingsFileSnapshot,
  createSettingsBridge,
} = require('../../src/runtime/main/settings-bridge');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createHostRuntimeController } = require('../../src/runtime/main/init-main');

module.exports = {
  assert,
  fs,
  os,
  path,
  EventEmitter,
  IPC_CHANNELS,
  readSettingsFileSnapshot,
  writeSettingsFileSnapshot,
  createSettingsBridge,
  createRendererKernel,
  createHostRuntimeController,
};
