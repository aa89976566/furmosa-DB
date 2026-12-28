import assert from 'node:assert/strict';
import test from 'node:test';
import { recordReceiptSource, timeLineEvent, recordLineReply } from '../webhook-timing';
import { buildJarAlreadyCreditedFlex, buildJarSuccessFlex, buildPointsCouponsMessages } from '../flex-hubs';
import {
  buildPreviewPointButton, newPreviewPointCardId, previewPointResult,
  previewReceiptPair, receiptTapEvents, processReceiptTaps, receiptClaim, trackedReceipt, readReceiptAction,
  readPreviewPointTap, takePreviewPointCard, readPreviewPointMessage, pointMessageEvents,
} from '../preview-point-trace';

test('獨立的測試卡號在顯示文字、按鈕、明細一致，不附帶會員識別資料', () => {
  const ids = new Set([newPreviewPointCardId(), newPreviewPointCardId()]);
  assert.equal(ids.size, 2);
  for (const id of ids) {
    const button = buildPreviewPointButton(id);
    assert.ok(button.type === 'flex');
    const [item] = (button.contents.footer as { contents: { action: { type: string; text: string } }[] }).contents;
    assert.equal(item.action.type, 'message');
    assert.equal(item.action.text, '查看我的點數 · P-' + id);
    assert.equal(readPreviewPointMessage(item.action.text), id);
    assert.equal(readPreviewPointTap('jd=cp_points&previewCard=' + id), id);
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

test('逐筆接受本次點數訊息，不因同批其他事件、缺重送欄位或首次有效重送而漏收', () => {
  const now = 123456789;
  const event = {
    type: 'message', mode: 'active', timestamp: now - 100,
    webhookEventId: 'evt', replyToken: 'reply', source: { type: 'user', userId: 'member' },
    message: { type: 'text', text: '查看我的點數 · P-920ADFFF' },
  };
  const skipped: string[] = [];
  const received = pointMessageEvents([null, { type: 'follow' }, event,
    { ...event, deliveryContext: { isRedelivery: true } },
    { ...event, message: { type:'text', text: '查看我的點數' } },
    { ...event, timestamp: now - 60001 }, { ...event, source: {type:'group'} },
    { ...event, mode:'standby' }, { ...event, replyToken: '' }],
    now, now - 120000, reason => skipped.push(reason));
  assert.deepEqual(received.map(x => x.id), ['920ADFFF','920ADFFF']);
  assert.deepEqual(skipped, ['other','other','unmatched','expired','source','inactive','missing']);
  assert.ok(!JSON.stringify(skipped).includes('member'));
  assert.equal(pointMessageEvents([event], now, now, () => {}).length, 0);
  for (const value of ['920ADFFF','查看我的點數 · 920ADFFF','查看我的點數 · P-920ADFFF ',
    '查看我的點數 · P-920adfff','jd=cp_points&previewCard=920ADFFF',null,89180384]) {
    assert.equal(readPreviewPointMessage(value), null);
  }
});

function receiptFixtures() {
  const { ids, messages } = previewReceiptPair({ pointsBalance: 2, totalPointsBalance: 2 });
  const now = 123456789;
  const events = messages.map((card, i) => {
    assert.ok(card.type === 'flex');
    const footer = card.contents.footer as { contents: {action: Record<string,string>}[] };
    const { data, ...visible } = footer.contents[0].action;
    assert.deepEqual(visible, { type: 'postback', label: '查看我的點數', displayText: '查看我的點數' });
    const text = JSON.stringify(card, (key, value) => key === 'data' ? undefined : value);
    assert.doesNotMatch(text, /previewCard|P-|earned|repeat|測試卡|已成功累積|\+1/);
    assert.ok(!text.includes(ids.earned) && !text.includes(ids.repeat));
    assert.match(text, /本店目前點數：2 點.*全部點數：2 點.*再集 8 點/);
    assert.equal(card.altText, i ? '已集過・示範（未加點）' : '集點成功・示範（未加點）');
    return { type: 'postback', mode: 'active', timestamp: now - 1, webhookEventId: 'event-' + i,
      replyToken: 'reply-' + i, source: { type: 'user', userId: 'member' }, postback: { data } };
  });
  return { now, ids, events };
}

test('兩張示範卡顯示相同按鈕，只有隱藏資料能分辨來源，舊卡不混入', () => {
  const { events, now, ids } = receiptFixtures();
  assert.notEqual(ids.earned, ids.repeat);
  const a = events[0];
  const skipped: string[] = [];
  const taps = receiptTapEvents([events[1], { ...a, type:'message' }, { ...a, timestamp: now-60001 },
    { ...a, postback: { data: a.postback.data + '&receipt=earned' } },
    { ...a, postback: { data: 'jd=cp_points&previewCard=' + ids.earned } },
    { ...a, source: { type:'group' } }, { ...a, mode:'standby' }, { ...a, webhookEventId:' ' }, a],
    now, now - 50, reason => skipped.push(reason));
  assert.deepEqual(taps.map(t => [t.receipt,t.id]), [['repeat', ids.repeat], ['earned', ids.earned]]);
  assert.deepEqual(skipped, ['other','expired','unmatched','unmatched','source','inactive','missing']);
});

test('同一批兩次點擊互不等待，重送只處理一次，第一張失敗仍能處理第二張', async () => {
  const { events, now, ids } = receiptFixtures();
  const taps = receiptTapEvents([events[0], events[1], events[0]], now, now - 10, assert.fail);
  const claims = new Set(Object.values(ids));
  const attempts: string[] = [], failures: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const task = processReceiptTaps(taps, async tap => {
    if (!await takePreviewPointCard(tap.id, async id => ({count:Number(claims.delete(id))}))) return;
    attempts.push(tap.receipt);
    if (tap.receipt === 'earned') { await pending; throw new Error('offline'); }
  }, key => failures.push(key));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(attempts, ['earned','repeat']);
  release();
  await task;
  assert.deepEqual(failures, ['earned']);
});

test('按來源分開保留兩筆計時，其他會員、頻道、舊卡及對調的卡片不會占用本次查詢', () => {
  const { ids } = receiptFixtures();
  const issued = (['earned', 'repeat'] as const).map(s => receiptClaim('window', s, ids[s], 'bot', 'user'));
  assert.notEqual(issued[0].id, issued[1].id);
  const rows = new Map(issued.map(row => [row.id, row.entityId]));
  for (const wrong of [
    receiptClaim('old','repeat',ids.repeat,'bot','user'),
    receiptClaim('window','repeat',ids.earned,'bot','user'),
    receiptClaim('window','repeat',ids.repeat,'other','user'),
    receiptClaim('window','repeat',ids.repeat,'bot','other'),
  ]) assert.notEqual(rows.get(wrong.id), wrong.entityId);
  assert.throws(() => receiptClaim('window','repeat',ids.repeat,'bot',''));
});

test('保留集點回覆原文及按鈕樣式，區分兩條同時處理的計時且不記卡號', async t => {
  const balances = {pointsBalance: 2, totalPointsBalance: 2};
  const cards = [buildJarSuccessFlex({...balances,pointsEarned:1}),buildJarAlreadyCreditedFlex(balances)];
  const logs: Record<string,unknown>[] = [];
  t.mock.method(console,'info', (_tag:string, row: Record<string,unknown>) => { logs.push(row); });
  const preview = { APP_ENV:'preview', VERCEL_ENV:'preview', VERCEL_GIT_COMMIT_REF:'codex/rf1216' };
  const emit = async (card: typeof cards[number], i:number, env: typeof preview) => {
    const source = i === 0 ? 'earned' : 'repeat';
    const initial = JSON.stringify(card);
    const tracked = trackedReceipt(card,source,'AB12CD34');
    assert.equal(JSON.stringify(card),initial);
    assert.ok(tracked.type === 'flex' && card.type === 'flex');
    assert.equal(tracked.altText,card.altText);
    assert.deepEqual(tracked.contents.body,card.contents.body);
    const {action,...styles} = (tracked.contents.footer as {contents:{action:{data:string}}[]}).contents[0];
    const {action:original,...normal} = (card.contents.footer as {contents:{action:{type:string}}[]}).contents[0];
    assert.equal(original.type,'message');
    assert.deepEqual(styles,normal);
    const parsed = readReceiptAction(action.data);
    assert.equal(parsed?.receipt,source);
    return timeLineEvent(performance.now(),'postback',async () => {
      recordReceiptSource(parsed!.receipt);
      await new Promise(resolve => setImmediate(resolve));
      recordLineReply('accepted');
      return 'handled';
    },Date.now()-50,env);
  };
  await Promise.all(cards.map((card,i) => emit(card,i,preview)));
  assert.deepEqual(logs.map(row=>row.receiptSource).sort(),['earned','repeat']);
  assert.ok(logs.every(row=>typeof row.eventToAcceptedMs==='number'));
  await emit(cards[0],0,{ ...preview, VERCEL_ENV:'production' });
  assert.equal('receiptSource' in logs[2],false);
  assert.doesNotMatch(JSON.stringify(logs),/AB12CD34|previewCard/);
});
