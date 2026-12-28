import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildJarIntroMessages } from '../refill-intro-flex';

describe('LINE refill introduction Flex', () => {
  it('returns one compact message with the real refill product photo and approved content', async () => {
    const messages = await buildJarIntroMessages();
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.type, 'flex');

    const json = JSON.stringify(messages[0]);
    assert.match(
      json,
      /https:\/\/hq\.furmosa\.com\/line\/refill\/intro-products\.png/,
    );
    assert.match(json, /\"hero\"/);
    assert.match(json, /\"type\":\"image\"/);
    for (const expected of [
      '棒棒牛',
      '菜菜雞',
      '脆脆鴨',
      '5條／罐',
      '27g／罐',
      '每瓶新罐輸入 8 位序號，累積 1 點',
      '集滿 10 點，兌換 NT$200 店家折價券',
      '第一罐與續罐',
      '8 位序號',
      '同一間店家',
      '菜菜雞也有鴨喉嚨',
    ]) {
      assert.match(json, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }

    for (const forbidden of ['7 種', '7種', '每兩週', '棒棒雞', '輪替', '首罐不計點']) {
      assert.doesNotMatch(json, new RegExp(forbidden));
    }

    assert.ok(Buffer.byteLength(json, 'utf8') <= 10 * 1024);
    if (messages[0]?.type === 'flex') {
      assert.ok(messages[0].altText.length <= 400);
      assert.equal((messages[0].contents as { type?: string }).type, 'bubble');
    }
  });
});
