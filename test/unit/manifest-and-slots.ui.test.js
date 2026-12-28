'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, validateAddonManifest, detectSlotConflicts, STATUSBAR_MANIFEST } = require('./manifest-and-slots.helpers');
veridgerKind('UI');

test('TC-025a (Framework UI Regions & Modal Slots): schema and slot-registry support overview-pane, page-section, modal, and semantic anchor metadata', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0008', () => {
  const multiRegionManifest = {
    schemaVersion: 4,
    pluginId: 'multi-region-addon',
    displayName: 'Multi-Region Addon',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: null },
    uiSlots: [
      { slot: 'overview-pane', slotId: 'multi-region.overview', anchor: 'overview-pane' },
      { slot: 'page-section', slotId: 'multi-region.automation', anchor: 'automation-page' },
      { slot: 'page-section', slotId: 'multi-region.customizations', anchor: 'customizations-page' },
      { slot: 'modal', slotId: 'multi-region.quick-modal' },
    ],
    isolation: {
      noTranslate: true,
      i18nSelfManaged: true,
      respectsNoTranslate: true,
      storageNamespace: 'multi-region-addon',
    },
    loadOrder: 40,
  };
  const val = validateAddonManifest(multiRegionManifest);
  assert.equal(val.ok, true);
  const slotRes = detectSlotConflicts([multiRegionManifest, STATUSBAR_MANIFEST]);
  assert.equal(slotRes.ok, true);
  assert.equal(slotRes.slots.bySlot['page-section'].length, 2);
  assert.equal(slotRes.slots.bySlot['page-section'][0].anchor, 'automation-page');
  assert.equal(slotRes.slots.bySlot.modal[0].slotId, 'multi-region.quick-modal');
}));
