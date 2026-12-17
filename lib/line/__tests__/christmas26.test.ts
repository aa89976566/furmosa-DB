import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { christmasForChat } from '../campaigns/christmas26.ts';
import { expandLineMessages } from '../expand-messages.ts';

const now = Date.parse('2026-12-17T10:00:00+08:00');
const stop = Date.parse('2026-12-26T00:00:00+08:00');
const asset = (path: string) => 'https://store.example' + path;
const prefix = 'jd=fm_xmas26&pick=';
const play = (key: string, time = now) => christmasForChat('user', 'postback', prefix + key, asset, time);
const start = () => christmasForChat('user', 'text', '聖誕回家測驗', asset, now);
const flex = (messages: ReturnType<typeof start>, index: number) => {
  const flex = messages?.[index];
  if (!flex || flex.type !== 'flex') throw new Error('Expected Flex message');
  return JSON.parse(JSON.stringify(flex));
};

test('LINE Christmas only matches the dedicated entry in a private chat', () => {
  const noAssets = () => { throw new Error('must not resolve campaign assets'); };
  for (const value of ['聖誕禮盒','幫我挑聖誕回家測驗','買零食','匠子俱樂部','換罐','購物車','結帳','雞霸','送狗狗','窩在沙發','C', prefix+'C']) {
    assert.equal(christmasForChat('user','text',value,noAssets,now), null);
  }
  for (const value of ['jd=fm_card','jd=shop','jd=jar_enter','jd=cp_groom','jd=fm_club','jd=fm_xmas26x&pick=C']) {
    assert.equal(christmasForChat('user','postback',value,noAssets,now), null);
  }
  for (const source of ['group','room','']) {
    assert.equal(christmasForChat(source,'text','聖誕回家測驗',noAssets,now),null);
    assert.equal(christmasForChat(source,'postback',prefix+'C',noAssets,now),null);
  }
  for (const key of ['','E','C-dog&pick=C-cat','C-cat ','constructor','__proto__']) {
    assert.equal(play(key),null);
  }
  const main = flex(start(),0);
  assert.match(main.altText,/你回到家/);
  const parts=main.contents.body.contents;
  assert.equal(parts[0].url,asset('/line/events/xmas26-door.jpg'));
  const [,hint,...buttons]=parts;
  assert.equal(hint.position,'absolute');
  assert.equal(hint.action,undefined);
  assert.equal(hint.contents[0].action,undefined);
  assert.equal(hint.contents[0].text,'憑直覺點一下，別幫牠美化 👇');
  assert.ok(main.altText.endsWith(hint.contents[0].text));
  assert.equal(hint.contents[0].adjustMode,'shrink-to-fit');
  assert.deepEqual(buttons.map((b:{action:{data:string}})=>b.action.data),['A','B','C','D'].map(k=>prefix+k));
  assert.deepEqual(buttons.map((b:{offsetStart:string})=>b.offsetStart),['5.45%','28%','50.5%','72.85%']);
  assert.match(hint.offsetBottom,/^\d+(?:\.\d+)?%$/);
  for (const b of buttons) {
    assert.deepEqual([b.offsetTop,b.width,b.height],['80.05%','21.2%','17%']);
    assert.ok(100-parseFloat(hint.offsetBottom)<parseFloat(b.offsetTop));
  }
  const fallback=flex(christmasForChat('user','postback',prefix+'retry',()=>'',now),0);
  assert.equal(fallback.contents.header.contents.at(-1).text,hint.contents[0].text);
  for (const path of ['xmas26-door.jpg','xmas26-knot.jpg']) {
    const bytes=readFileSync(new URL('../../../public/line/events/'+path,import.meta.url));
    assert(bytes.length>10000 && bytes.length<1000000 && bytes.readUInt16BE(0)===0xffd8);
  }
  assert.deepEqual(play('retry'),start());
});

test('C asks first, then provides exactly one box followed by the separate hook', () => {
  const first=flex(play('C'),1);
  assert.equal(first.contents.type,'bubble');
  assert(!JSON.stringify(first).includes('variant='));
  const buttons=first.contents.footer.contents;
  assert.equal(buttons.length,2);
  for(const [index,species,sku,box,other] of [
    [0,'dog','65427300516217','狗狗聖誕紅盒','cat'],
    [1,'cat','65427300548985','貓咪聖誕綠盒','dog'],
  ] as const) {
    const action=buttons[index].action;
    assert.equal(action.type,'postback');
    assert.equal(action.data,prefix+'C-'+species);
    const picked=flex(christmasForChat('user','postback',action.data,asset,now),1);
    const cards=picked.contents.contents;
    assert.equal(cards.length,2);
    assert.equal(cards[0].body.contents[1].text,box);
    assert.equal(cards[0].body.contents[3].text,'NT$450');
    assert.equal(cards[1].body.contents[3].text,'NT$149');
    assert.match(cards[1].body.contents[2].text,/鑰匙給這隻掛/);
    assert.match(cards[1].body.contents[5].text,/另售/);
    for(const [j,id] of [[0,sku],[1,'65344959119737']] as const){
      const url=new URL(cards[j].hero.action.uri);
      assert.equal(url.origin,'https://furmosa.com');
      assert.equal(url.searchParams.get('variant'),id);
      assert.equal(url.href,cards[j].footer.contents[0].action.uri);
      assert.equal(url.searchParams.get('utm_source'),'line');
    }
    assert.equal(picked.quickReply.items[0].action.data,prefix+'C-'+other);
  }
  const all=flex(play('all'),1).contents.contents;
  assert.equal(all.length,12);
  assert.deepEqual(all[0].footer,first.contents.footer);
});

test('Short note, carousel and links stay inside one reply, with the original A/B/D order', () => {
  for(const k of ['A','B','C','C-dog','C-cat','D','all']) {
    const msgs=play(k);
    if (!msgs) throw new Error('Missing reply');
    assert.equal(expandLineMessages(msgs).length,2);
    const body=flex(msgs,1).contents;
    assert.ok(Buffer.byteLength(JSON.stringify(body))<(body.type==='bubble'?30000:50000));
    assert.doesNotMatch(JSON.stringify(msgs),/\{\{|Merry2026/);
  }
  for (const [k,keys] of [['A',['duo','cynthia','candle']],['B',['jiba','veggie','lamb','venison']],['D',['knot','fly','cat']]] as const) {
    const cards=flex(play(k),1).contents.contents;
    assert.equal(cards.length,keys.length);
    keys.forEach((key,i)=>{
      const u=new URL(cards[i].hero.action.uri);
      if(key==='knot'){
        assert.equal(u.host,'line.me');
        assert.equal(cards[i].hero.url,asset('/line/events/xmas26-knot.jpg'));
      } else assert.equal(u.searchParams.get('utm_content'),key);
    });
  }
});
test('Taipei expiry applies equally to entry, second choices and replay', () => {
  const end=christmasForChat('user','text','聖誕回家測驗',asset,stop);
  assert.equal(end?.length,1);
  assert.equal(end?.[0].type,'text');
  for(const key of ['A','B','C','C-dog','C-cat','D','all','retry']){
    assert.deepEqual(play(key,stop),end);
    assert.deepEqual(play(key,NaN),end);
    assert.notDeepEqual(play(key,stop-1),end);
  }
});
