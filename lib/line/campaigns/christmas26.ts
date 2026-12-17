// 匠寵 2026 聖誕回家測驗。活動文字與連結只供卡片顯示，結帳以官網為準。
// 不載入會員、購物車、折扣或庫存。只由已驗證並限流的對話入口處理。

const story = {
  "question": [
    "你回到家，門才剛打開⋯",
    "牠的第一個反應是什麼？"
  ],
  "hint": "憑直覺點一下，別幫牠美化 👇",
  "expiry": "2026-12-26T00:00:00+08:00",
  "outOfSeason": "今年的聖誕小測驗結束囉！還想幫牠挑禮物，歡迎從下方選單逛逛，或直接問小編。",
  "choices": {
    "A": {
      "label": "撲向你",
      "say": "撲向我 🐾",
      "type": "牠喔，太愛你了啦。",
      "story": "你只是下樓倒個垃圾，牠撲上來的架勢，像是三年沒見到你。",
      "tail": "「有沒有想我？」這題牠答完了。換你蹲下來，跟牠說「我也好想你」。",
      "items": [
        "duo",
        "cynthia",
        "candle"
      ],
      "bridge": "給你們兩個的禮物"
    },
    "B": {
      "label": "盯著外帶",
      "say": "盯著外帶 🍗",
      "type": "嘴巴又癢了齁，小吃貨！",
      "story": "你把外帶從左手換到右手，牠的頭也跟著轉。再換一次，還是沒看你。",
      "tail": "「好啦，有幫你買。」你吃你的雞排，牠也有自己的雞霸。",
      "items": [
        "jiba",
        "veggie",
        "lamb",
        "venison"
      ],
      "bridge": "雞霸和三款百元內零食"
    },
    "C": {
      "label": "窩在沙發",
      "say": "窩在沙發 🛋️",
      "type": "看來，你欠牠一份聖誕禮物。",
      "story": "你說「我回來了！」牠坐在沙發上，靜靜地看了你三秒。",
      "tail": "那個眼神，你很熟吧？「我在家顧了一整天，啊我的咧？」",
      "items": [
        "gift"
      ],
      "bridge": "聖誕禮盒"
    },
    "D": {
      "label": "衝出門",
      "say": "衝出門 🐕",
      "type": "看來，今天在家沒放夠電。",
      "story": "你才剛進門，牠就想衝出去玩。你說「先讓我坐一下」，牠立刻把拉繩叼到沙發邊。",
      "tail": "「好啊，你坐著拉。」",
      "items": [
        "knot",
        "fly",
        "cat"
      ],
      "bridge": "今晚換你陪牠玩"
    }
  },
  "collectionTitle": "匠寵聖誕選禮",
  "collectionIntro": "第一張先選禮盒要送給誰。往左滑，還有聖誕掛勾、雞霸、三款百元內零食、主寵組、動物溝通、珍奶蠟燭和陪玩玩具。",
  "all": "看全部 12 款",
  "retry": "再選一次",
  "gift": {
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/E8_81_96_E8_AA_95_E5_93_80_E5_B1_85_E5_B7_A5_E4_BD_9C_E5_8D_80_E5_9F_9F-1-_E6_8B_B7_E8_B2_9D-10-600x600.jpg?v=1796224031",
    "title": "毛孩聖誕禮盒",
    "tag": "匠寵・聖誕限定",
    "moment": "小聲說一句「這盒你的」，看牠還坐不坐得住。",
    "priceText": "每盒 NT$450",
    "question": "這盒要給誰拆？",
    "color": "#82332A"
  },
  "pets": {
    "C-dog": {
      "button": "送狗狗",
      "say": "送給狗狗 🐶",
      "message": "紅盒給狗狗拆。往左滑，還有一款給你的聖誕小物。",
      "bridge": "給狗狗，也給你",
      "items": [
        "red",
        "hook"
      ],
      "switch": "換選貓咪"
    },
    "C-cat": {
      "button": "送貓咪",
      "say": "送給貓咪 🐱",
      "message": "綠盒給貓咪拆。往左滑，還有一款給你的聖誕小物。",
      "bridge": "給貓咪，也給你",
      "items": [
        "green",
        "hook"
      ],
      "switch": "換選狗狗"
    }
  },
  "catalog": [
    "gift",
    "hook",
    "jiba",
    "veggie",
    "lamb",
    "venison",
    "duo",
    "cynthia",
    "candle",
    "knot",
    "fly",
    "cat"
  ]
};
const goods = {
  "red": {
    "href": "https://furmosa.com/products/furmosa-christmas-pet-party-set?variant=65427300516217&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=red",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/E8_81_96_E8_AA_95_E5_93_80_E5_B1_85_E5_B7_A5_E4_BD_9C_E5_8D_80_E5_9F_9F-1-_E6_8B_B7_E8_B2_9D-11-600x600.jpg?v=1796224030",
    "price": 450,
    "title": "狗狗聖誕紅盒",
    "tag": "聖誕限定",
    "lead": "雞霸 50g、咕咕雞丁、蔓越莓洋芋片、聖誕餅乾。",
    "terms": "",
    "button": "看狗狗紅盒",
    "color": "#A7212A",
    "priceText": "NT$450",
    "moment": "平常都是牠陪你拆包裹，這次換你陪牠拆。"
  },
  "green": {
    "href": "https://furmosa.com/products/furmosa-christmas-pet-party-set?variant=65427300548985&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=green",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/E8_81_96_E8_AA_95_E5_93_80_E5_B1_85_E5_B7_A5_E4_BD_9C_E5_8D_80_E5_9F_9F-1-_E6_8B_B7_E8_B2_9D-6-1-600x600.jpg?v=1796224031",
    "price": 450,
    "title": "貓咪聖誕綠盒",
    "tag": "聖誕限定",
    "lead": "貓草雞丁、蔓越莓洋芋片、櫻花蝦餅。",
    "terms": "",
    "button": "看貓咪綠盒",
    "color": "#176046",
    "priceText": "NT$450",
    "moment": "別急著收盒子，那是牠的第二份聖誕禮物。"
  },
  "jiba": {
    "href": "https://furmosa.com/products/chicken-fillet?variant=56882074452345&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=jiba",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/furmosa-chicken-ugc-oppa-20260916_640x640.jpg?v=1789587475",
    "price": 165,
    "priceText": "NT$165",
    "title": "嚎大大雞霸｜原味 50g",
    "tag": "狗狗的夜市雞排",
    "lead": "台灣雞肉壓成一大片，低溫烘烤。",
    "terms": "犬用，請撕成適口小塊。",
    "button": "幫牠加一份雞霸",
    "color": "#9A3D16",
    "moment": "你買宵夜也會想到的那個人，剛好有四隻腳。"
  },
  "veggie": {
    "href": "https://furmosa.com/products/%E8%8F%9C%E8%8F%9C%E9%9B%9E-%E5%96%AE%E6%94%AF%E5%B0%8F%E7%A6%AE%E5%8C%85?variant=65334426239353&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=veggie",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/furmosa-caicai-chicken-cover_640x640.png?v=1795532115",
    "price": 45,
    "priceText": "NT$45",
    "title": "菜菜雞｜單支 15g",
    "tag": "百元有找・成犬成貓",
    "lead": "台灣手作烘乾小點，單支裝。",
    "terms": "請剝成小塊，陪牠慢慢吃。",
    "button": "選一支菜菜雞",
    "color": "#576020",
    "moment": "你才掰了一小口，牠的下巴就擱在你膝蓋上了。"
  },
  "lamb": {
    "href": "https://furmosa.com/products/%E9%AA%B0%E5%AD%90%E7%BE%8A%E8%82%BA%E7%8D%8E%E5%8B%B5%E5%8C%85-20g?variant=65432231707001&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=lamb",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/exec-02cc605f-0ff5-4ec9-b43c-fa20a305a9df_640x640.png?v=1796257553",
    "price": 89,
    "priceText": "NT$89",
    "title": "骰子羊肺獎勵包｜20g",
    "tag": "百元有找・犬用",
    "lead": "單一羊肺切成小丁，適合當訓練獎勵。",
    "terms": "適合能正常咀嚼的狗狗。",
    "button": "看看骰子羊肺",
    "color": "#894028",
    "moment": "你還沒說「握手」，牠就把兩隻手都給你了。"
  },
  "venison": {
    "href": "https://furmosa.com/products/%E9%B9%BF%E8%80%B3%E5%B0%8F%E5%9A%BC%E5%8C%85-20g?variant=65432231838073&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=venison",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/exec-c0142bb5-d93c-414e-be3a-62a35038d862_640x640.png?v=1796257589",
    "price": 99,
    "priceText": "NT$99",
    "title": "鹿耳小嚼包｜20g",
    "tag": "百元有找・犬用",
    "lead": "單一鹿耳，適合喜歡慢慢啃的小型犬。",
    "terms": "請全程陪同。容易整口吞或咀嚼吃力的狗狗不適合。",
    "button": "看看鹿耳小嚼包",
    "color": "#865126",
    "moment": "明明有自己的窩，啃鹿耳還是要靠著你的腳。"
  },
  "duo": {
    "href": "https://furmosa.com/products/%E9%9B%9E%E6%8E%92%E5%8A%A0%E8%A0%9F-%E5%8C%A0%E5%AF%B5-%E8%A0%9F%E5%80%8B%E8%A0%9F%E7%87%AD-%E8%81%AF%E5%90%8D%E7%8A%92%E8%B3%9E%E7%B5%84?utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=duo",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/furmosa-chicken-wax-yellow_640x640.png?v=1794412371",
    "price": 399,
    "priceText": "NT$399",
    "title": "雞排加蠟｜主寵犒賞組",
    "tag": "匠寵 × 蠟個蠟燭",
    "lead": "原味雞霸一份、珍奶造型香氛蠟燭一顆，四款香氣任選。",
    "terms": "蠟燭為飼主用品，請放在毛孩碰不到的地方。",
    "button": "挑一款喜歡的香氣",
    "color": "#8A4319",
    "moment": "你們今天都很乖，雞排給牠，珍奶蠟燭給你。"
  },
  "cynthia": {
    "href": "https://furmosa.com/products/cynthia-%E8%A5%BF%E4%BA%9E-%E5%8B%95%E7%89%A9%E6%BA%9D%E9%80%9A%E9%A0%90%E7%B4%84?utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=cynthia",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/cynthia-animal-communication-pink-hero_640x640.png?v=1793927861",
    "price": 1000,
    "priceText": "NT$1,000 起",
    "title": "西亞｜動物溝通預約",
    "tag": "Cynthia 一對一",
    "lead": "西亞一對一動物溝通，可選即時或非即時圖文。",
    "terms": "健康在世非即時圖文方案 NT$1,000 起，付款後由匠寵以 LINE 確認預約。",
    "button": "看方案與預約方式",
    "color": "#972048",
    "moment": "天天聽你說心事的牠，會不會也有話想跟你說？"
  },
  "candle": {
    "href": "https://furmosa.com/products/%E7%8F%8D%E5%A5%B6%E9%80%A0%E5%9E%8B%E9%A6%99%E6%B0%9B%E8%A0%9F%E7%87%AD-tungcandle-%E8%A0%9F%E5%80%8B%E8%A0%9F%E7%87%AD?utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=candle",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/tungcandle-bubble-tea-yellow-cover_640x640.png?v=1794922881",
    "price": 250,
    "priceText": "NT$250",
    "title": "珍奶造型香氛蠟燭",
    "tag": "蠟個蠟燭・飼主用",
    "lead": "大豆蠟做的奶茶、蜂蠟做的珍珠，四款香氣任選。",
    "terms": "飼主用蠟燭，不含雞霸。請放在毛孩碰不到的地方。",
    "button": "挑一款香氣",
    "color": "#804A20",
    "moment": "牠睡了，這杯珍奶留給終於坐下來的你。"
  },
  "knot": {
    "href": "https://line.me/R/oaMessage/%40furmosa/?%E5%B0%8F%E7%B7%A8%E5%A5%BD%EF%BC%8C%E8%AB%8B%E5%95%8F%E3%80%8C%E6%97%BA%E4%BE%86%E5%A6%82%E6%84%8F%E7%B5%90%E3%80%8D%E4%B8%AD%E5%9C%8B%E7%B5%90%E6%8B%89%E6%89%AF%E7%B9%A9%E5%8F%AF%E4%BB%A5%E5%96%AE%E8%B2%B7%E5%97%8E%EF%BC%9F%E6%83%B3%E7%9F%A5%E9%81%93%E5%83%B9%E6%A0%BC%E5%92%8C%E7%8F%BE%E8%B2%A8%E7%8B%80%E6%B3%81%EF%BC%8C%E8%AC%9D%E8%AC%9D%EF%BC%81",
    "photo": "/line/events/xmas26-knot.jpg",
    "price": null,
    "priceText": "單購請洽小編",
    "title": "旺來如意結｜中國結拉扯繩",
    "tag": "狗狗陪玩・示意圖",
    "lead": "牠叼一頭，你握另一頭，在家就能玩拔河。",
    "terms": "請全程陪玩，玩完收好。",
    "button": "用 LINE 問小編",
    "color": "#A32927",
    "moment": "你又故意輸了，誰叫牠贏的時候連屁股都在搖。"
  },
  "fly": {
    "href": "https://furmosa.com/products/duraforce-%E8%BF%B4%E5%8A%9B%E9%8F%A2-%E5%B0%8F?variant=65165729825145&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=fly",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/Untitled_design_-_2025-05-15T171800.947_640x640.png?v=1794350814",
    "price": 415,
    "priceText": "NT$415",
    "title": "DURAFORCE 迴力鏢｜小",
    "tag": "狗狗陪玩",
    "lead": "小款約 22 公分，適合在空地玩拋接。",
    "terms": "訂購前請先確認供貨顏色。",
    "button": "看看狗狗迴力鏢",
    "color": "#2E5970",
    "moment": "你最愛看的，是牠叼著迴力鏢朝你跑回來的樣子。"
  },
  "cat": {
    "href": "https://furmosa.com/products/pink-purple-mesh-cat-toy?variant=65380821893497&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=cat",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/furmosa-mesh-pink-cover_640x640.png?v=1795883043",
    "price": 39,
    "priceText": "NT$39",
    "title": "雙頭羽毛咬咬彈力網",
    "tag": "貓咪陪玩",
    "lead": "粉紫款約 40 公分，貼著地面輕拖，停一下再讓牠撲。",
    "terms": "請在旁陪玩，玩完記得收好。",
    "button": "選粉紫羽毛玩具",
    "color": "#80355B",
    "moment": "牠以為自己藏得很好，扭了兩下的屁股卻出賣了牠。"
  },
  "hook": {
    "href": "https://furmosa.com/products/%E7%88%AC%E7%89%86%E8%81%96%E8%AA%95%E5%B0%8F%E5%8D%AF%E5%92%AA%E7%A3%81%E9%90%B5%E6%8E%9B%E5%8B%BE?variant=65344959119737&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=hook",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/meowsew-christmas-cat-hook-cover_640x640.jpg?v=1795624826",
    "price": 149,
    "priceText": "NT$149",
    "title": "爬牆聖誕小卯咪磁鐵掛勾",
    "tag": "喵縫生活・飼主小物",
    "moment": "鑰匙給這隻掛，抱抱留給沙發上那隻。",
    "lead": "吸在鐵門上，翹起的貓尾巴剛好掛鑰匙。",
    "terms": "圖左一為藕霧粉膚。單個販售，禮盒另售。",
    "button": "挑一隻幫我掛鑰匙",
    "color": "#95421D"
  }
};

type PickKey = keyof typeof story.choices;
type Sku = keyof typeof goods;
type Pet = keyof typeof story.pets;
type ShelfItem = Sku | 'gift';
type Action = {type:'postback'; label:string; data:string; displayText:string};
type Message = (
  { type:'text'; text:string } |
  { type:'flex'; altText:string; contents:Record<string,unknown> }
) & {quickReply?:{items:{type:'action';action:Action}[]}};
const choices: PickKey[] = ['A','B','C','D'];
const list = story.catalog as ShelfItem[];
const pets: Pet[] = ['C-dog','C-cat'];
const endMs = Date.parse(story.expiry);
const prefix = 'jd=fm_xmas26&pick=';
const post = (pick:string,label:string,displayText:string):Action =>
  ({type:'postback',label,displayText,data:prefix+pick});
const chip = (pick:string,label:string) =>
  ({type:'action' as const,action:post(pick,label,label)});
const txt = (text:string, props:Record<string,unknown>={}) =>
  ({type:'text',text,wrap:true,color:'#282521',size:'md',...props});
const box = (contents:unknown[], other:Record<string,unknown>={}) =>
  ({type:'box',layout:'vertical',contents,...other});
const flex = (altText:string, contents:Record<string,unknown>):Message =>
  ({type:'flex',altText,contents});
const imageURL = (url:string) => {
  try {
    const x = new URL(url);
    return x.protocol==='https:' && !x.username && !x.password && !x.hash &&
      url.length<=2000 && !/[\s{}]/.test(url) && !x.hostname.endsWith('.invalid');
  } catch {return false;}
};

// 四個選項依序對準情境照底部的圓圈。點擊照片其他部分不觸發回覆。
function option(k:PickKey,i:number){
  const c=story.choices[k];
  return box([],{
    position:'absolute',offsetTop:'80.05%',offsetStart:['5.45%','28%','50.5%','72.85%'][i],
    width:'21.2%',height:'17%',paddingAll:'0px',
    action:post(k,k+' '+c.label,c.say)
  });
}
function quiz(hero:string):Message {
  const notification=story.question.join('')+story.hint;
  if(hero) {
    // 從底部定位，提示的下緣固定在選項上方，不改變照片比例或按鈕範圍。
    const hint=box([txt(story.hint,{
      size:'14px',weight:'bold',align:'center',color:'#FFF6E5',wrap:false,adjustMode:'shrink-to-fit'
    })],{
      position:'absolute',offsetBottom:'22%',offsetStart:'8%',width:'84%',
      backgroundColor:'#342014E8',cornerRadius:'18px',paddingAll:'5px'
    });
    const body=box([
      {type:'image',url:hero,aspectRatio:'4:5',aspectMode:'fit',size:'full'},
      hint,
      ...choices.map(option)
    ],{paddingAll:'0px',backgroundColor:'#F5E6CC'});
    return flex(notification,{type:'bubble',size:'giga',direction:'ltr',body});
  }
  const header=box([...story.question,story.hint].map(s=>txt(s,{
    size:'md',align:'center',weight:'bold',color:'#14110B'
  })),{backgroundColor:'#F5E6CC',paddingAll:'14px'});
  const body=box(choices.map(k=>{
    const c=story.choices[k];
    return box([txt(k+'  '+c.label,{weight:'bold',align:'center',color:'#14110B'})],
      {action:post(k,k+' '+c.label,c.say),paddingAll:'12px',backgroundColor:'#FFFCF5',cornerRadius:'20px'});
  }),{paddingAll:'12px',spacing:'sm',backgroundColor:'#F5E6CC'});
  return flex(notification,{type:'bubble',size:'mega',direction:'ltr',header,body});
}

function christmasEntry(hero:string,now=Date.now()):Message[] {
  if(!Number.isFinite(now)||now>=endMs) throw new RangeError('聖誕活動已結束，請重新確認活動內容');
  if(!imageURL(hero)) throw new TypeError('請填入公開 HTTPS 題卡圖片網址');
  return [quiz(hero)];
}
function product(key:Sku,knot:string) {
  const p=goods[key];
  const action={type:'uri',label:p.button,uri:p.href};
  const url=key==='knot'?knot:p.photo;
  // 圖片網址未設定時仍保留「詢問單購」卡，不使用過期促銷圖。
  const hero=imageURL(url)
    ? {type:'image',url,size:'full',aspectRatio:'1:1',aspectMode:'fit',backgroundColor:'#FFFFFF',action}
    : box([txt('你拉一下，換我拉！',{size:'xl',weight:'bold',align:'center',color:'#812D1B'})],
        {height:'180px',justifyContent:'center',paddingAll:'12px',backgroundColor:'#FFCC46',action});
  return {
    type:'bubble',size:'kilo',hero,
    body:box([
      txt(p.tag,{color:p.color,size:'xs',weight:'bold'}),
      txt(p.title,{size:'lg',weight:'bold',margin:'sm'}),
      txt(p.moment,{size:'md',margin:'sm',color:'#30291F'}),
      txt(p.priceText,{size:'lg',weight:'bold',color:p.color,margin:'sm'}),
      txt(p.lead,{size:'sm',margin:'md',color:'#494742'}),
      ...(p.terms?[txt(p.terms,{size:'xs',color:'#686059',margin:'md'})]:[])
    ],{paddingAll:'16px'}),
    footer:box([{type:'button',style:'primary',height:'sm',color:p.color,action}],
      {paddingAll:'12px',paddingTop:'0px'})
  };
}
// 先呈現一款禮盒，等好友自行指定狗狗或貓咪才組出對應的商品連結。
function giftCard(size:'mega'|'kilo'){
  const g=story.gift;
  const buttons=pets.map(pet=>{
    const b=story.pets[pet];
    return {type:'button',style:'primary',height:'sm',flex:1,
      color:goods[b.items[0] as Sku].color,action:post(pet,b.button,b.say)};
  });
  return {
    type:'bubble',size,direction:'ltr',
    hero:{type:'image',url:g.photo,aspectRatio:'1:1',aspectMode:'fit',size:'full'},
    body:box([
      txt(g.tag,{color:g.color,size:'xs',weight:'bold'}),
      txt(g.title,{size:'lg',weight:'bold',margin:'sm'}),
      txt(g.moment,{size:'md',margin:'sm',color:'#30291F'}),
      txt(g.priceText,{size:'lg',margin:'sm',weight:'bold',color:g.color}),
      txt(g.question,{size:'md',weight:'bold',margin:'md'})
    ],{paddingAll:'16px'}),
    footer:box(buttons,{layout:'horizontal',spacing:'sm',paddingAll:'12px',paddingTop:'0px'})
  };
}
function products(keys:ShelfItem[],title:string,knot:string,full=false,pet?:Pet):Message {
  const solo=keys.length===1 && keys[0]==='gift';
  const m=solo
    ? flex(story.gift.title+'｜'+story.gift.question+' 送狗狗或送貓咪',giftCard('mega'))
    : flex(title+'｜'+keys.map(k=>k==='gift'?story.gift.title:goods[k].title).join('、'),
        {type:'carousel',contents:keys.map(k=>k==='gift'?giftCard('kilo'):product(k,knot))});
  const other=pet==='C-dog'?'C-cat':'C-dog';
  const change=pet?[{type:'action' as const,action:post(other,story.pets[pet].switch,story.pets[other].say)}]:[];
  m.quickReply={items:[...change,chip('retry',story.retry),...(full?[]:[chip('all',story.all)])]};
  return m;
}

// 未匹配的事件沿用原本流程。只由已處理來源驗證的 LINE 回覆程式呼叫。
function christmasReply(data:string,hero='',now=Date.now(),knot=''):Message[] | null {
  if(typeof data!=='string'||!data.startsWith(prefix)) return null;
  const pick=data.slice(prefix.length);
  if(![...choices,...pets,'all','retry'].includes(pick)) return null;
  if(!Number.isFinite(now)||now>=endMs) return [{type:'text',text:story.outOfSeason}];
  if(pick==='retry') return [quiz(imageURL(hero)?hero:'')];
  if(pick==='C-dog' || pick==='C-cat'){
    const pet=story.pets[pick];
    return [{type:'text',text:pet.message},products(pet.items as Sku[],pet.bridge,knot,false,pick)];
  }
  if(pick==='all') return [
    flex(story.collectionTitle,{type:'bubble',size:'mega',body:box([
      txt(story.collectionTitle,{size:'lg',weight:'bold',color:'#1A4936'}),
      txt(story.collectionIntro,{margin:'md'})
    ])}),
    products(list,'聖誕選物',knot,true)
  ];
  const c=story.choices[pick as PickKey];
  // 一封短箋保留一個對話框，避開共用回覆程式按 LF 自動拆成多則的行為。
  const message:Message={type:'text',text:[c.type,c.story,c.tail].join('\u2028\u2028')};
  return [message,products(c.items as ShelfItem[],c.bridge,knot)];
}

// 僅接收好友本人傳來的完整關鍵字、這張卡的按鈕。既有商店和換罐事件直接交回原流程。
export function christmasForChat(
  source: string,
  kind: 'text' | 'postback',
  value: string,
  assetUrl: (path: string) => string,
  now = Date.now(),
): Message[] | null {
  if (source !== 'user' || typeof value !== 'string') return null;
  if (kind === 'text') {
    if (value.trim() !== '聖誕回家測驗') return null;
    if (!Number.isFinite(now) || now >= endMs) return [{ type: 'text', text: story.outOfSeason }];
    return christmasEntry(assetUrl('/line/events/xmas26-door.jpg'), now);
  }
  if (kind !== 'postback' || !value.startsWith(prefix)) return null;
  return christmasReply(value, assetUrl('/line/events/xmas26-door.jpg'), now, assetUrl(goods.knot.photo));
}
