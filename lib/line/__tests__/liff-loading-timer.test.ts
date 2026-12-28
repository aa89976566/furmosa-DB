import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const source = fs.readFileSync(
  path.join(process.cwd(), 'components/liff/use-liff.ts'),
  'utf8',
);

test('LIFF slow-loading timer stops after authentication succeeds', () => {
  assert.match(
    source,
    /setIdToken\(token\);\s*window\.clearTimeout\(slowTimer\);\s*setState\('ready'\);/,
  );
});

test('LIFF slow-loading timer stops after initialization fails', () => {
  assert.match(
    source,
    /window\.clearTimeout\(slowTimer\);\s*setError\(message\);\s*setState\('error'\);/,
  );
});

test('browser preloads one SDK before effects, then shares receipt init or falls back to npm', () => {
  const firstRender = source.split('export function useLiff')[0];
  assert.match(firstRender, /typeof window !== 'undefined' && !earlyModule && !window\.__rf1216Boot &&\s*!window\.__rf1216ProfileBoot \? import\('@line\/liff'\)/);
  assert.match(source, /const direct = isReceipt && window\.__rf1216Boot;/);
  assert.match(source, /await \(direct \|\| earlyModule \|\| \(isReceipt \? loadReceiptModule\(\) : null\)\)/);
  assert.match(firstRender, /webpackIgnore: true/);
  assert.match(source, /launch \? await launch\.ready/);
  assert.match(source, /if \(!launch\) await liff\.init/);
});
