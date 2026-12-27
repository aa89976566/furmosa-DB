import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { preparePetWrite, readPets, type PetSnapshot } from '../member-pet-book';
import { petCommand } from '../member-pets';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');

test('web and LINE see both saved pets, switching accounts clears cards, a stale save blocks editing', async () => {
  const dom = new JSDOM('<div id="mount"></div>', { url: 'https://example.test/liff/refill?view=pets' });
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Event', 'navigator']) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
  }
  const React = require('react');
  Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
  const { act, createElement } = React;
  const { createRoot } = require('react-dom/client');
  const { PetBook } = require('@/app/liff/profile/member-pets');
  const mount = document.getElementById('mount')!;
  const root = createRoot(mount);
  const old = globalThis.fetch;
  const snapshots = new Map<string, PetSnapshot>();
  let conflict = false;
  globalThis.fetch = async (url, opts) => {
    assert.equal(url, '/api/line/liff/pets');
    assert.equal(opts?.cache, 'no-store');
    const { idToken, command } = JSON.parse(String(opts?.body));
    const subject = idToken.split('-')[0];
    const parsed = petCommand.parse(command);
    const state = snapshots.get(subject) ?? { member: null, book: null };
    if (parsed.action === 'save') {
      if (conflict) return Response.json({}, { status: 409 });
      state.book = preparePetWrite(subject, state, parsed).book;
      snapshots.set(subject, state);
    }
    return Response.json(readPets(subject, state));
  };
  const open = async (idToken: string) => act(async () => { root.render(createElement(PetBook, { idToken })); });
  const click = async (label: string) => {
    const button = Array.from(mount.querySelectorAll('button')).find(b => b.textContent?.includes(label));
    assert.ok(button, label);
    await act(async () => { button.click(); });
  };
  const add = async (name: string) => {
    await click('新增毛孩');
    const input = mount.querySelector<HTMLInputElement>('input[required]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('儲存資料');
  };
  try {
    await open('alice-web');
    assert.match(mount.textContent!, /家裡的第一位毛孩/);
    await add('小丸');
    await add('海苔');
    await open('alice-line');
    assert.deepEqual(Array.from(mount.querySelectorAll('h3'), n => n.textContent), ['小丸','海苔']);
    await click('編輯資料');
    await click('取消');
    await open('bob-web');
    assert.doesNotMatch(mount.textContent!, /小丸|海苔/);
    await open('alice-web');
    conflict = true;
    await click('編輯資料');
    await click('儲存資料');
    assert.match(mount.querySelector('[role=alert]')!.textContent!, /重新載入/);
    assert.ok(mount.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled);
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    globalThis.fetch = old;
  }
});
