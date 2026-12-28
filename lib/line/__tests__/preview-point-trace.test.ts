import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPointsCouponsMessages } from '../flex-hubs';
import {
  buildPreviewPointButton, newPreviewPointCardId, previewPointResult,
  readPreviewPointTap, takePreviewPointCard,
} from '../preview-point-trace';

test('獨立的測試卡號在顯示文字、按鈕、明細一致，不附帶會員識別資料', () => {
  const ids = new Set([newPreviewPointCardId(), newPreviewPointCardId()]);
  assert.equal(ids.size, 2);
  for (const id of ids) {
    const button = buildPreviewPointButton(id);
    assert.ok(button.type === 'flex');
    const [item] = (button.contents.footer as { contents: { action: { data: string; displayText: string } }[] }).contents;
    assert.equal(readPreviewPointTap(item.action.data), id);
    assert.ok(item.action.displayText.includes(id));
    assert.ok(JSON.stringify(button.contents.body).includes(id));
    const cards = buildPointsCouponsMessages({
      customerName: 'PRIVATE', customerCode: 'TEST-CODE', pointsBalance: 2,
      totalPointsBalance: 2, jarsDeposited: 2, storeName: '好好寵物美容', storeId: 'local',
    });
    const before = JSON.stringify(cards);
    const result = previewPointResult(id, cards);
    assert.ok(result.type === 'flex' && JSON.stringify(result.contents.body).includes(id));
    const json = JSON.stringify(result);
    assert.match(json, /本店目前點數：2 點/);
    assert.match(json, /全部點數：2 點/);
    assert.match(json, /再集 8 點即可兌換 NT\$200/);
    assert.doesNotMatch(json, /postback|PRIVATE|TEST-CODE|footer|quickReply|uri/);
    assert.equal(JSON.stringify(cards), before);
  }
});
test('舊卡、重複參數、錯誤及其他操作不得當作測試卡', () => {
  for (const data of ['jd=cp_points', 'jd=cp_groom&previewCard=ABCD1234',
    'jd=cp_points&previewCard=ABCD1234&previewCard=ABCD1234',
    'jd=cp_points&previewCard=ABC', 'jd=cp_points&previewCard=ABCD1234%20', null]) {
    assert.equal(readPreviewPointTap(data), null);
  }
  assert.throws(() => buildPreviewPointButton('private@email'));
  assert.throws(() => previewPointResult('ABCD1234', [{type:'text',text:'not a balance'}]));
});
test('僅接收已發出卡片一次，重按和同時點按不再發第二張', async () => {
  const waiting = new Set(['ABCD1222']);
  const claim = async (id: string) => ({ count: Number(waiting.delete(id)) });
  assert.equal(await takePreviewPointCard('ABCD1211', claim), false);
  const claims = await Promise.all(Array.from({ length: 10 }, () => takePreviewPointCard('ABCD1222', claim)));
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(await takePreviewPointCard('ABCD1222', claim), false);
});
