'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assertAllowed } = require('./v501-sink-analyzer-and-boundaries.helpers');
veridgerKind('UI');

test('AST analyzer preserves zero false positives on benign UI/DOM patterns', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0094', () => {
  const benignCases = [
    ['Plain textContent update', `
      function render(el, label) {
        el.textContent = String(label || '');
      }
    `],
    ['Safe https URL assignment', `
      function setDocLink(a, slug) {
        a.href = 'https://example.com/docs/' + encodeURIComponent(slug);
      }
    `],
    ['Promise.withResolvers benign data flow', `
      async function loadValue() {
        const { promise, resolve } = Promise.withResolvers();
        resolve('status-ready');
        return await promise;
      }
    `],
    ['Reverse loop over childNodes length', `
      function collectChildren(root) {
        const stk = [root];
        const kids = root.childNodes;
        if (kids && kids.length) {
          for (let i = kids.length - 1; i >= 0; i -= 1) {
            stk.push(kids[i]);
          }
        }
        return stk;
      }
    `],
    ['Toast payload.action plain object literal', `
      function notify(hp, action) {
        const payload = { message: 'Saved' };
        payload.action = { label: String(action.label || ''), onClick: action.onClick };
        hp.showToast(payload);
      }
    `],
    ['Array filter and find on safe labels', `
      function pickLabel(items) {
        const kept = ['ok', 'ready', 'done'].filter((s) => s.length >= 2);
        return kept.find((s) => s === 'ready') || items[0];
      }
    `],
    ['Object.create benign options inheritance', `
      const defaults = { title: 'Panel', order: 10 };
      const opts = Object.create(defaults);
      const out = opts.title;
    `],
    ['WeakMap benign element metadata', `
      const meta = new WeakMap();
      function tag(el) {
        meta.set(el, 'mounted');
        return meta.get(el);
      }
    `],
  ];

  for (const [label, code] of benignCases) {
    assertAllowed(label, code);
  }
}));
