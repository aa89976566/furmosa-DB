import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LINE_MENU_HINT_GUEST, LINE_MENU_HINT_REGISTERED } from '../line-copy';

import { buildJarHubItems } from '../brand-worlds';
import { buildMainMenuMessages, buildStorePickerMessages } from '../flex-menu';
import {
  buildWorldHubMessages,
  buildRegisterGateMessages,
  buildJarExplainMessages,
  buildButtonMenuFlex,
  buildFrogProjectMessages,
  buildEventsCenterMessages,
  buildJarExplainTopicMessages,
  buildJarStartMessages,
  buildJarAlreadyCreditedFlex,
  buildJarSuccessFlex,
  buildMemberHubMessages,
  buildPointsCouponsMessages,
  buildPartnerApplyMessages,
} from '../flex-hubs';
import { WORLD_THEME } from '../card-theme';
import { getLiffUrlIfConfigured } from '../liff-config';
import {
  buildComicJarMessages,
} from '../comic-menu';

function flexFrom(msgs: { type: string }[]) {
  return msgs.find((m) => m.type === 'flex') as {
    type: 'flex';
    contents: {
      type?: string;
      contents?: unknown[];
      footer?: { contents?: unknown[] };
      body?: { contents?: unknown[] };
    };
  };
}

function countButtons(flex: ReturnType<typeof flexFrom>): number {
  let n = 0;
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const x of node) walk(x);
      return;
    }
    const o = node as { type?: string; contents?: unknown };
    if (o.type === 'button') n += 1;
    if (o.contents) walk(o.contents);
    for (const v of Object.values(o)) {
      if (v && typeof v === 'object' && v !== o.contents) walk(v);
    }
  };
  walk(flex.contents);
  return n;
}

describe('buildMainMenuMessages', () => {
  it('備援選單與正式圖文選單使用同一組入口', () => {
    const msgs = buildMainMenuMessages({ body: '測試內文', registered: false });
    const flex = flexFrom(msgs);
    assert.ok(flex);
    assert.equal(flex.contents.type, 'bubble');
    assert.equal(countButtons(flex), 6);
    const raw = JSON.stringify(flex.contents);
    assert.match(raw, /買零食/);
    assert.match(raw, /換罐／買第一罐/);
    assert.match(raw, /會員中心/);
    assert.match(raw, /輸入序號/);
    assert.match(raw, /點數折價券/);
    assert.match(raw, /申請合作/);
    assert.doesNotMatch(raw, /問問匠寵|一起野放/);
    assert.doesNotMatch(raw, /預約美容|漂亮一下/);
    assert.match(raw, /"type":"button"/);
    assert.doesNotMatch(raw, /carousel/);
    assert.doesNotMatch(raw, /訂閱爆罐|領福利|產品導購|粉絲專頁/);
  });
});

describe('canonical visible navigation', () => {
  it('uses the same FURMOSA blue presenter and exposes no retired navigation copy', () => {
    const serialized = JSON.stringify(buildMainMenuMessages({ registered: true }));

    assert.match(serialized, /#2368B5/);
    assert.match(serialized, /買零食/);
    assert.match(serialized, /換罐／買第一罐/);
    assert.match(serialized, /會員中心/);
    assert.match(serialized, /輸入序號/);
    assert.match(serialized, /點數折價券/);
    assert.match(serialized, /申請合作/);
    assert.doesNotMatch(serialized, /一起野放|回家|美容預約|四格/);
  });

  it('keeps onboarding hints on the six canonical functions only', () => {
    const hints = `${LINE_MENU_HINT_REGISTERED}\n${LINE_MENU_HINT_GUEST}`;
    assert.doesNotMatch(hints, /一起野放|回家|美容預約|四格/);
    assert.match(hints, /線上購物|換罐計畫|會員中心|輸入序號|點數折價券/);
  });
});


describe('開戶合作店按鈕', () => {
  it('使用純 postback，不附 displayText，避免點一次再產生第二個文字事件', async () => {
    const msgs = await buildStorePickerMessages();
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]?.type, 'flex');
    const raw = JSON.stringify(msgs[0]);
    assert.match(raw, /"type":"postback"/);
    assert.match(raw, /jd=store&c=/);
    assert.match(raw, /選擇合作店家/);
    assert.doesNotMatch(raw, /美容合作店/);
    assert.doesNotMatch(raw, /"displayText"/);
  });
});

describe('垂直按鈕選單', () => {
  it('buildButtonMenuFlex 產出 button 元件', () => {
    const flex = buildButtonMenuFlex({
      altText: '測試',
      theme: WORLD_THEME.jar,
      title: '換罐計劃',
      items: [
        {
          label: '開戶',
          action: { type: 'postback', data: 'jd=jar_reg' },
          style: 'primary',
        },
      ],
    });
    if (flex.type !== 'flex') assert.fail('expected a flex message');
    assert.equal(flex.contents.type, 'bubble');
    assert.match(JSON.stringify(flex), /"type":"button"/);
    assert.doesNotMatch(JSON.stringify(flex), /carousel/);
  });
});

describe('換罐計劃選單', () => {
  const guestIds = [
    'jar_explain_intro',
    'jar_reg',
    'jar_stores',
    'jar_faq',
  ];

  it('未開戶：只顯示可用入口，換罐介紹 highlight', () => {
    const hub = buildJarHubItems(false);
    const ids = hub.items.map((i) => i.id);
    assert.deepEqual(ids, guestIds);
    assert.equal(hub.primaryId, 'jar_explain_intro');
    assert.deepEqual(
      hub.items.map((i) => i.label),
      ['什麼是換罐計劃？', '幫毛孩開戶', '查看合作店', '毛爸媽常問'],
    );
    assert.ok(!ids.includes('jar_explain'));
    assert.ok(!ids.includes('jar_enter'));
    assert.ok(!ids.includes('jar_member'));
    assert.ok(!ids.includes('redeem_coupon'));
  });

  it('已開戶：不再顯示開戶，直接保留會員與換罐功能', () => {
    const hub = buildJarHubItems(true);
    const ids = hub.items.map((i) => i.id);
    assert.deepEqual(ids, [
      'jar_explain_intro',
      'jar_enter',
      'jar_member',
      'redeem_coupon',
      'jar_stores',
      'jar_faq',
    ]);
    assert.equal(hub.primaryId, 'jar_explain_intro');
    assert.equal(hub.items.find((i) => i.id === 'jar_reg'), undefined);
    assert.equal(hub.items.find((i) => i.id === 'jar_member')!.label, '我的會員與紀錄');
    assert.equal(hub.items.find((i) => i.id === 'redeem_coupon')!.label, '點數換折價');
    assert.equal(hub.items.find((i) => i.id === 'jar_faq')!.label, '毛爸媽常問');
  });

  it('圖文選單入口會依會員狀態隱藏重複開戶', () => {
    const guestRaw = JSON.stringify(buildComicJarMessages(false));
    const memberRaw = JSON.stringify(buildComicJarMessages(true));

    assert.match(guestRaw, /幫毛孩開戶/);
    assert.doesNotMatch(memberRaw, /幫毛孩開戶/);
    assert.match(memberRaw, /我的會員與紀錄/);
  });

  it('有 LIFF URL 時提供換罐與首罐入口', () => {
    const hub = buildJarHubItems(true, {
      refillLiffUrl: 'https://liff.line.me/2009953429-1hqRSGV8',
    });
    assert.equal(hub.items[1]?.id, 'jar_refill_pay');
    assert.equal(hub.items[1]?.label, '換罐／買第一罐');
    assert.equal(hub.items[1]?.uri, 'https://liff.line.me/2009953429-1hqRSGV8');
    assert.equal(hub.primaryId, 'jar_explain_intro');
    assert.deepEqual(
      hub.items.map((i) => i.id),
      [
        'jar_explain_intro',
        'jar_refill_pay',
        'jar_enter',
        'jar_member',
        'redeem_coupon',
        'jar_stores',
        'jar_faq',
      ],
    );
  });

  it('Rich Menu 換罐計劃依會員狀態顯示正確入口', () => {
    const guestRaw = JSON.stringify(flexFrom(buildComicJarMessages(false)).contents);
    assert.match(guestRaw, /幫毛孩開戶/);
    assert.doesNotMatch(guestRaw, /我的會員與紀錄/);
    assert.doesNotMatch(guestRaw, /輸入序號/);

    const memberRaw = JSON.stringify(flexFrom(buildComicJarMessages(true)).contents);
    assert.match(memberRaw, /我的會員與紀錄/);
    assert.match(memberRaw, /輸入序號/);
    assert.doesNotMatch(memberRaw, /幫毛孩開戶/);
  });

  it('有註冊 LIFF URL 時，幫毛孩開戶直接打開新版視窗', () => {
    const hub = buildJarHubItems(false, {
      registerLiffUrl: 'https://liff.line.me/2009953429-register',
    });
    const register = hub.items.find((item) => item.id === 'jar_reg');
    assert.equal(register?.uri, 'https://liff.line.me/2009953429-register');
    assert.equal(register?.message, undefined);
  });

  it('已開戶且有會員 LIFF URL 時，會員入口直接打開完整會員頁', () => {
    const hub = buildJarHubItems(true, {
      profileLiffUrl: 'https://liff.line.me/2009953429-profile',
    });
    const member = hub.items.find((item) => item.id === 'jar_member');
    assert.equal(member?.uri, 'https://liff.line.me/2009953429-profile');
    assert.equal(member?.message, undefined);
  });

  it('只回選單卡；換罐介紹為 primary highlight', () => {
    const guest = buildWorldHubMessages('jar', { registered: false });
    assert.equal(guest.length, 1);
    assert.equal(guest[0]?.type, 'flex');
    const flex = flexFrom(guest);
    assert.equal(flex.contents.type, 'bubble');
    // 未開戶只保留說明、開戶、合作店與常見問題。
    const raw = JSON.stringify(flex.contents);
    assert.equal(countButtons(flex), 0);
    assert.match(raw, /什麼是換罐計劃？/);
    assert.match(raw, /幫毛孩開戶/);
    assert.match(raw, /毛爸媽常問/);
    assert.match(raw, /查看合作店/);
    assert.doesNotMatch(raw, /我的會員與紀錄/);
    assert.doesNotMatch(raw, /點數換折價/);
    assert.doesNotMatch(raw, /輸入序號/);
    assert.match(raw, /空罐先別丟/);
    assert.match(raw, /換罐計畫/);
    assert.match(raw, /從這裡開始/);
    assert.match(raw, /#2F6FBB/);
    assert.match(raw, /#FFD348/);
    assert.match(raw, /#FFFAF0/);
    assert.doesNotMatch(raw, /dialogue-bg-nose-v3\.jpg/);
    assert.doesNotMatch(raw, /#1F5C45/);
    assert.doesNotMatch(raw, /這計劃到底幹嘛/);
    assert.doesNotMatch(raw, /先別急著問客服/);
    assert.doesNotMatch(raw, /吃完別丟/);
    assert.match(raw, /"backgroundColor":"#2F6FBB"/);
    assert.doesNotMatch(raw, /線上預購換罐/);
    const registerUrl = getLiffUrlIfConfigured('register');
    const guestUris = [...raw.matchAll(/"uri":"([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(guestUris, registerUrl ? [registerUrl] : []);
    assert.doesNotMatch(raw, /點下面按鈕/);
    assert.doesNotMatch(raw, /"type":"button"/);
    assert.match(raw, /"type":"message"/);
    assert.doesNotMatch(raw, /carousel/);

    const member = buildWorldHubMessages('jar', { registered: true });
    assert.equal(member.length, 1);
    const memberFlex = flexFrom(member);
    assert.equal(countButtons(memberFlex), 0);
    const memberRaw = JSON.stringify(memberFlex.contents);
    assert.match(memberRaw, /輸入序號/);
    assert.match(memberRaw, /點數換折價/);
    assert.doesNotMatch(memberRaw, /幫毛孩開戶/);
    assert.match(memberRaw, /我的會員與紀錄/);
    assert.match(memberRaw, /"type":"message"/);
    assert.match(memberRaw, /"backgroundColor":"#2F6FBB"/);
    assert.doesNotMatch(memberRaw, /點數換好康/);
  });
});

describe('活動內容', () => {
  it('嗷嗚計劃：輪播 cover＋對話氣泡（無傑克）', () => {
    const msgs = buildFrogProjectMessages({ registered: false, includeHub: false });
    assert.equal(msgs[0]?.type, 'image');
    const img = msgs[0] as { originalContentUrl: string };
    assert.match(img.originalContentUrl, /chaos-frog\.png/);
    const texts = msgs.filter((m) => m.type === 'text') as { text: string }[];
    assert.ok(texts.length >= 2);
    const joined = texts.map((t) => t.text).join('\n');
    assert.match(joined, /青蛙誰在怕/);
    assert.match(joined, /青蛙凍乾/);
    assert.doesNotMatch(joined, /傑克|【/);
    assert.ok(msgs.length <= 5);
  });

  it('活動中心：輪播 cover＋邀請丟想法（bark）', () => {
    const msgs = buildEventsCenterMessages({ registered: false, includeHub: false });
    assert.equal(msgs[0]?.type, 'image');
    const img = msgs[0] as { originalContentUrl: string };
    assert.match(img.originalContentUrl, /chaos-events\.png|poster\.jpg/);
    const texts = msgs.filter((m) => m.type === 'text') as { text: string }[];
    assert.ok(texts.length >= 1);
    const joined = texts.map((t) => t.text).join('\n');
    assert.match(joined, /汪！活動中心報到/);
    assert.match(joined, /丟想法/);
    assert.match(joined, /你提的點子/);
    assert.match(joined, /下一檔活動/);
    assert.doesNotMatch(joined, /沒梗了/);
    assert.doesNotMatch(joined, /你家那句/);
    assert.doesNotMatch(joined, /【/);
    assert.ok(msgs.length <= 5);
  });
});

describe('未開戶擋序號', () => {
  it('垂直按鈕＋立刻開戶', () => {
    const msgs = buildRegisterGateMessages();
    const flex = flexFrom(msgs);
    const raw = JSON.stringify(flex);
    assert.match(raw, /立刻開戶|先幫毛孩開戶|開戶/);
    if (getLiffUrlIfConfigured('register')) {
      assert.match(raw, /https:\/\/liff\.line\.me\//);
      assert.doesNotMatch(raw, /next=enter/);
    } else {
      assert.match(raw, /next=enter/);
    }
    assert.equal(flex.contents.type, 'bubble');
    assert.ok(countButtons(flex) >= 1);
    assert.doesNotMatch(raw, /carousel/);
  });
});

describe('開戶後返回原入口', () => {
  it('輸入序號入口會把開戶完成後的下一步帶回序號流程', () => {
    const raw = JSON.stringify(buildRegisterGateMessages('請先開戶', {
      registerLiffUrl: 'https://liff.line.me/register-id',
      returnIntent: 'enter_code',
    }));
    assert.match(raw, /next=enter_code/);
  });

  it('會員中心入口會把開戶完成後的下一步帶到會員頁', () => {
    const raw = JSON.stringify(buildRegisterGateMessages(undefined, {
      registerLiffUrl: 'https://liff.line.me/register-id',
      returnIntent: 'profile',
      reason: 'profile',
    }));
    assert.match(raw, /return=%2Fliff%2Frefill%3Fview%3Dprofile/);
    assert.match(raw, /會員資料/);
    assert.doesNotMatch(raw, /罐底序號才能/);
  });

  it('點數折價券入口使用點數情境，不誤用序號提示', () => {
    const raw = JSON.stringify(buildRegisterGateMessages(undefined, {
      registerLiffUrl: 'https://liff.line.me/register-id',
      returnIntent: 'profile',
      reason: 'savings',
    }));
    assert.match(raw, /點數|折價券/);
    assert.doesNotMatch(raw, /罐底序號才能/);
  });
});

describe('訪客／缺店家／完整會員入口矩陣', () => {
  it('缺店家會員取得自助補登按鈕，完成後返回原功能', () => {
    const raw = JSON.stringify(buildRegisterGateMessages(undefined, {
      mode: 'complete_store',
      registerLiffUrl: 'https://liff.line.me/register-id',
      returnIntent: 'refill',
    }));
    assert.match(raw, /補上合作店家/);
    assert.match(raw, /return=%2Fliff%2Frefill/);
    assert.doesNotMatch(raw, /聯絡原店|聯絡.*HQ|立刻開戶/);
  });

  it('完整會員維持會員中心，不再顯示註冊或補店家', () => {
    const raw = JSON.stringify(buildMemberHubMessages({
      customerName: 'Test 99',
      customerCode: 'furmosa-0099',
      pointsBalance: 13,
      jarsDeposited: 3,
      petName: '毛孩',
      storeName: '好好寵物美容',
      availableCouponCount: 0,
    }, {
      refillLiffUrl: 'https://liff.line.me/refill',
    }));
    assert.match(raw, /好好寵物美容/);
    assert.match(raw, /線上預購換罐/);
    assert.doesNotMatch(raw, /立刻開戶|補上合作店家/);
  });
});

describe('換罐說明', () => {
  it('首次與重複登錄都直接顯示本店和全部點數，兌換只按本店進度', () => {
    for (const totalPointsBalance of [2, 12]) {
      const balances = { pointsBalance: 2, totalPointsBalance };
      for (const message of [buildJarSuccessFlex({ ...balances, pointsEarned: 1 }), buildJarAlreadyCreditedFlex(balances)]) {
        const card = flexFrom([message]);
        const text = JSON.stringify(card.contents);
        assert.match(text, /本店目前點數：2 點/);
        assert.ok(text.includes(`全部點數：${totalPointsBalance} 點`));
        assert.match(text, /再集 8 點即可兌換 NT\$200 店家折價券/);
        assert.doesNotMatch(text, /目前可兌|jd=cp_groom/);
        assert.equal(countButtons(card), 1);
        const button = card.contents.footer?.contents?.[0] as { action: unknown };
        assert.deepEqual(button.action, {
          type: 'message', label: '查看我的點數', text: '查看我的點數',
        });
        assert.doesNotMatch(text, /previewCard|P-[A-F0-9]{8}|liff\.line\.me|jd=cp_points/);
      }
    }
  });

  it('三個說明按鈕（店家改在主選單，不重複）', () => {
    const msgs = buildJarExplainMessages();
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]?.type, 'flex');
    const flex = flexFrom(msgs);
    assert.equal(countButtons(flex), 3);
    const raw = JSON.stringify(flex);
    assert.match(raw, /什麼是換罐計劃？/);
    assert.match(raw, /流程/);
    assert.match(raw, /毛爸媽常問/);
    assert.match(raw, /想先看哪一段/);
    assert.doesNotMatch(raw, /合作店家|配合店家/);
    assert.doesNotMatch(raw, /點下面按鈕/);
    assert.doesNotMatch(raw, /carousel/);
    assert.doesNotMatch(JSON.stringify(msgs), /換罐怎麼玩/);
  });

  it('點介紹：單一 Flex 顯示真實產品照、三款換罐內容與集點規則', async () => {
    const msgs = await buildJarExplainTopicMessages('intro');
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]?.type, 'flex');
    const raw = JSON.stringify(msgs[0]);
    assert.match(raw, /棒棒牛/);
    assert.match(raw, /菜菜雞/);
    assert.match(raw, /脆脆鴨/);
    assert.match(raw, /5條／罐/);
    assert.match(raw, /27g／罐/);
    assert.match(raw, /每瓶新罐輸入 8 位序號，累積 1 點/);
    assert.match(raw, /集滿 10 點，兌換 NT\$200 店家折價券/);
    assert.match(raw, /第一罐與續罐.*8 位序號.*1 點/);
    assert.doesNotMatch(raw, /首罐不計點/);
    assert.match(raw, /線上預購換罐/);
    assert.match(raw, /"text":"開始換罐"/);
    assert.match(raw, /"type":"image"/);
    assert.match(raw, /"hero"/);
    assert.match(raw, /https:\/\/hq\.furmosa\.com\/line\/refill\/intro-products\.png/);
    assert.doesNotMatch(raw, /dialogue-bg-nose-v3\.jpg/);
    assert.doesNotMatch(raw, /7 種|每兩週|棒棒雞/);
  });

  it('開始換罐：已開戶回下一步卡，不含開戶文案', () => {
    const msgs = buildJarStartMessages({
      registered: true,
      customerName: '豆豆',
      refillLiffUrl: 'https://liff.line.me/example',
    });
    assert.equal(msgs.length, 1);
    const raw = JSON.stringify(msgs);
    assert.match(raw, /開始換罐/);
    assert.match(raw, /先線上預購，再到綁定合作店領取/);
    assert.match(raw, /"style":"primary"[^}]*"type":"uri","label":"線上預購換罐","uri":"https:\/\/liff\.line\.me\/example"/);
    assert.match(raw, /"type":"message","label":"到店換罐｜查看合作店","text":"查看合作店"/);
    assert.ok(raw.indexOf('線上預購換罐') < raw.indexOf('到店換罐｜查看合作店'));
    assert.doesNotMatch(raw, /美容預約|預約美容/);
    assert.match(raw, /輸入序號/);
    assert.match(raw, /我的會員/);
    assert.doesNotMatch(raw, /幫毛孩開戶/);
    assert.doesNotMatch(raw, /立即開戶/);
    assert.doesNotMatch(raw, /先幫毛孩開好戶/);
    assert.doesNotMatch(raw, /#1F5C45|"style":"secondary"|"style":"link"/);
    assert.equal((raw.match(/"color":"#2368B5"/g) ?? []).length, 5);
  });

  it('我的會員使用同一套藍色按鈕並直接提供預購與輸入序號', () => {
    const msgs = buildMemberHubMessages({
      customerName: 'Test 99',
      customerCode: 'furmosa-0099',
      pointsBalance: 13,
      jarsDeposited: 3,
      petName: '毛孩',
      storeName: '淡水妞妞',
      availableCouponCount: 0,
    }, {
      refillLiffUrl: 'https://liff.line.me/refill',
    });
    assert.equal(msgs.length, 1);
    const raw = JSON.stringify(msgs[0]);
    assert.match(raw, /我的會員/);
    assert.match(raw, /Test 99/);
    assert.match(raw, /淡水妞妞/);
    assert.match(raw, /目前點數：13/);
    assert.match(raw, /線上預購換罐/);
    assert.match(raw, /輸入序號/);
    assert.match(raw, /換罐紀錄/);
    assert.match(raw, /點數折價券/);
    assert.match(raw, /jd=cp_points/);
    assert.equal((raw.match(/"color":"#2368B5"/g) ?? []).length, 4);
    assert.doesNotMatch(raw, /一起野放|回家|預約美容|美容預約|下面有四格|下面四格/);
    assert.doesNotMatch(raw, /"style":"secondary"|"style":"link"/);
  });

  it('點數折價券使用獨立卡片，不重複整張會員中心', () => {
    const msgs = buildPointsCouponsMessages({
      customerName: 'Test 99',
      customerCode: 'furmosa-0099',
      pointsBalance: 13,
      jarsDeposited: 3,
      petName: '毛孩',
      storeId: 'mer_0029',
      storeName: '好好寵物美容',
      canRedeemGrooming: true,
      availableCouponCount: 0,
    });
    assert.equal(msgs.length, 1);
    const raw = JSON.stringify(msgs[0]);
    assert.match(raw, /點數折價券/);
    assert.match(raw, /目前點數：13/);
    assert.match(raw, /10 點/);
    assert.match(raw, /NT\$200/);
    assert.match(raw, /好好寵物美容/);
    assert.match(raw, /兌換 NT\$200 折價券/);
    assert.match(raw, /換罐紀錄/);
    assert.doesNotMatch(raw, /線上預購換罐|我的會員|一起野放|回家|預約美容|美容預約/);
  });

  it('申請合作使用獨立說明卡，不接會員或舊版導覽', () => {
    const msgs = buildPartnerApplyMessages();
    assert.equal(msgs.length, 1);
    const raw = JSON.stringify(msgs[0]);
    assert.match(raw, /申請合作/);
    assert.match(raw, /店家名稱與所在區域/);
    assert.match(raw, /聯絡人與電話/);
    assert.match(raw, /進貨／寄賣／換罐計畫/);
    assert.match(raw, /直接在對話框留下資料/);
    assert.match(raw, /jd=partner_support/);
    assert.doesNotMatch(raw, /jd=shop_support/);
    assert.doesNotMatch(raw, /會員中心|輸入序號|一起野放|回家|預約美容|美容預約/);
  });

  it('開始換罐：未開戶只引導開戶，不假裝已可輸入序號', () => {
    const msgs = buildJarStartMessages({
      registered: false,
      registerLiffUrl: null,
    });
    const raw = JSON.stringify(msgs);
    assert.match(raw, /開始換罐/);
    assert.match(raw, /幫毛孩開戶/);
    assert.match(raw, /jar_reg&next=refill/);
    assert.doesNotMatch(raw, /jar_reg&next=enter/);
    assert.match(raw, /"text":"查看合作店"/);
    assert.doesNotMatch(raw, /輸入序號/);
    assert.doesNotMatch(raw, /已開戶/);
  });

  it('開始換罐：正式註冊 LIFF 已設定時直接開啟新版視窗', () => {
    const msgs = buildJarStartMessages({
      registered: false,
      registerLiffUrl: 'https://liff.line.me/2009953429-register',
    });
    const raw = JSON.stringify(msgs);
    assert.match(raw, /https:\/\/liff\.line\.me\/2009953429-register\?return=%2Fliff%2Frefill/);
    assert.doesNotMatch(raw, /jar_reg&next=enter/);
  });

  it('點流程：無圖八幕故事卡', async () => {
    const msgs = await buildJarExplainTopicMessages('flow');
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]?.type, 'flex');
    const raw = JSON.stringify(msgs);
    assert.ok(msgs.every((m) => m.type !== 'image'));
    assert.match(raw, /dialogue-bg-nose-v3\.jpg/);
    assert.match(raw, /"position":"absolute"/);
    assert.match(raw, /換罐循環故事/);
    assert.match(raw, /線上預購第一罐/);
    assert.match(raw, /棒棒牛、菜菜雞、脆脆鴨/);
    assert.match(raw, /NT\$129/);
    assert.match(raw, /NT\$99/);
    assert.match(raw, /到店完成換罐/);
    assert.match(raw, /第一罐與續罐|每瓶新罐/);
    assert.doesNotMatch(raw, /首罐不計點/);
    assert.match(raw, /滿 10 點/);
    assert.match(raw, /NT\$200/);
    assert.match(raw, /同一間店/);
    assert.doesNotMatch(raw, /毛孩去美容|美容店確認預約|每換一次就集 1 點/);
    assert.doesNotMatch(raw, /玩法很簡單/);
  });

  it('點 FAQ：單一 Flex 含正式規則', async () => {
    const msgs = await buildJarExplainTopicMessages('faq');
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]?.type, 'flex');
    const raw = JSON.stringify(msgs[0]);
    assert.match(raw, /dialogue-bg-nose-v3\.jpg/);
    assert.match(raw, /第一罐多少錢/);
    assert.match(raw, /NT\$129/);
    assert.match(raw, /NT\$99/);
    assert.match(raw, /空罐/);
  });
});
