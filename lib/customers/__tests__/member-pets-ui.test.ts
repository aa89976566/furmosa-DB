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

test('web linking can be declined, failed confirmation requires a fresh review, namesakes keep separate edit buttons', async () => {
  const dom = new JSDOM('<div id="mount"></div>', { url: 'https://example.test/' });
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Event', 'navigator']) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
  }
  const React = require('react');
  Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
  const { act, createElement } = React;
  const { createRoot } = require('react-dom/client');
  const { AccountPetBook } = require('@/app/liff/profile/account-pet-book');
  const { emptyPet } = require('../member-pets');
  const mount = document.getElementById('mount')!;
  const root = createRoot(mount);
  const cat = { ...emptyPet, name: '阿福', id: crypto.randomUUID(), species: 'cat', estimatedAge: 9, allergies: '蝦子' };
  const dog = { ...cat, id: 'primary', species: 'dog', estimatedAge: 11, allergies: '雞肉' };
  let links = 0, reviews = 0;
  const gateway = {
    request: async () => ({ version: 'v1', pets: links === 2 ? [dog, cat] : [cat] }),
    review: async () => { reviews++; return { kind: 'confirm', webCount: 1, lineCount: 1, sameNames: true }; },
    confirm: async () => { if (++links === 1) throw Error('changed since preview'); },
  };
  const click = async (label: string) => {
    const button = Array.from(mount.querySelectorAll('button')).find(b => b.textContent === label);
    assert.ok(button, label);
    await act(async () => { button.click(); });
  };
  try {
    await act(async () => {root.render(createElement(AccountPetBook, { gateway, linked: false, reloadHref: '/', canLink: false }));});
    assert.match(mount.textContent!, /測試站尚未設定 LINE 綁定/);
    assert.match(mount.textContent!, /蝦子/);
    assert.ok(!Array.from(mount.querySelectorAll('button')).some(b => b.textContent === '綁定 LINE'));
    assert.equal(reviews, 0);
    await act(async () => {root.render(createElement(AccountPetBook, { gateway, linked: false, reloadHref: '/' }));});
    await click('綁定 LINE');
    assert.match(mount.textContent!, /同名/);
    assert.doesNotMatch(mount.textContent!, /雞肉|蝦子/);
    await click('先不要');
    assert.equal(links, 0);
    assert.match(mount.textContent!, /蝦子/);
    await click('綁定 LINE');
    await click('確認綁定並共用');
    assert.ok(mount.querySelector('[role=alert]'));
    await click('重新確認帳號');
    assert.equal(links, 1);
    assert.equal(reviews, 3);
    await click('確認綁定並共用');
    assert.ok(mount.querySelector('button[aria-label="編輯阿福・犬的資料"]'));
    assert.ok(mount.querySelector('button[aria-label="編輯阿福・貓的資料"]'));
    await click('阿福・貓');
    assert.match(mount.textContent!, /蝦子/);
    assert.doesNotMatch(mount.textContent!, /雞肉/);
    await click('阿福・犬');
    assert.match(mount.textContent!, /雞肉/);
    assert.doesNotMatch(mount.textContent!, /蝦子/);
  } finally {
    await act(async () => {root.unmount();});
    dom.window.close();
  }
});
