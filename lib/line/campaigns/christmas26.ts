// 匠寵 2026 聖誕回家測驗。商品詳情與官網加購分開，庫存及結帳金額由 Shopify 確認。
// 對話僅產生卡片，不建立訂單、不操作會員或付款。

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
      "story": "我鞋都還沒脫，牠已經把玩具叼來了。",
      "tail": "「好啦，陪你玩一下。」這句話通常要說三次。",
      "items": [
        "fly",
        "cat"
      ],
      "bridge": "今晚換你陪牠玩"
    }
  },
  "collectionTitle": "匠寵聖誕選禮",
  "collectionIntro": "先選狗狗或貓咪的禮盒，往左滑還有零食、玩具和給你的禮物。",
  "all": "看全部選物",
  "retry": "再選一次",
  "gift": {
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/E8_81_96_E8_AA_95_E5_93_80_E5_B1_85_E5_B7_A5_E4_BD_9C_E5_8D_80_E5_9F_9F-1-_E6_8B_B7_E8_B2_9D-10-600x600.jpg?v=1796224031",
    "title": "毛孩聖誕禮盒",
    "tag": "聖誕限定",
    "moment": "小聲說「這盒你的」，看牠還坐不坐得住。",
    "priceText": "每盒 NT$450",
    "question": "這盒要給誰拆？"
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
    "fly",
    "cat"
  ]
};
const goods = {
  "red": {
    "href": "https://furmosa.com/products/furmosa-christmas-pet-party-set?variant=65427300516217&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=red",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/E8_81_96_E8_AA_95_E5_93_80_E5_B1_85_E5_B7_A5_E4_BD_9C_E5_8D_80_E5_9F_9F-1-_E6_8B_B7_E8_B2_9D-11-600x600.jpg?v=1796224030",
    "priceText": "NT$450",
    "title": "狗狗聖誕紅盒",
    "tag": "狗狗限定",
    "spec": "雞霸 50 g ＋ 3 款點心",
    "moment": "平常牠陪你拆包裹，今天換你陪牠拆。",
    "terms": ""
  },
  "green": {
    "href": "https://furmosa.com/products/furmosa-christmas-pet-party-set?variant=65427300548985&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=green",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/E8_81_96_E8_AA_95_E5_93_80_E5_B1_85_E5_B7_A5_E4_BD_9C_E5_8D_80_E5_9F_9F-1-_E6_8B_B7_E8_B2_9D-6-1-600x600.jpg?v=1796224031",
    "priceText": "NT$450",
    "title": "貓咪聖誕綠盒",
    "tag": "貓咪限定",
    "spec": "3 款點心 ・ 57 g",
    "moment": "別急著收盒子，那是牠的第二份禮物。",
    "terms": ""
  },
  "jiba": {
    "href": "https://furmosa.com/products/chicken-fillet?variant=56882074452345&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=jiba",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/furmosa-chicken-ugc-oppa-20260916_640x640.jpg?v=1789587475",
    "priceText": "NT$165",
    "title": "嚎大大雞霸",
    "tag": "狗狗零食",
    "spec": "雞肉原味 ・ 50 g",
    "moment": "你吃你的雞排，牠在旁邊吃自己的。",
    "terms": "撕成小塊，陪牠慢慢吃。"
  },
  "veggie": {
    "href": "https://furmosa.com/products/%E8%8F%9C%E8%8F%9C%E9%9B%9E-%E5%96%AE%E6%94%AF%E5%B0%8F%E7%A6%AE%E5%8C%85?variant=65334426239353&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=veggie",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/furmosa-caicai-chicken-cover_640x640.png?v=1795532115",
    "priceText": "NT$45",
    "title": "菜菜雞",
    "tag": "成犬成貓",
    "spec": "單支裝 ・ 15 g",
    "moment": "你才掰一小口，牠的下巴就擱到你膝蓋上了。",
    "terms": "請剝成小塊，陪牠慢慢吃。"
  },
  "lamb": {
    "href": "https://furmosa.com/products/%E9%AA%B0%E5%AD%90%E7%BE%8A%E8%82%BA%E7%8D%8E%E5%8B%B5%E5%8C%85-20g?variant=65432231707001&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=lamb",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/exec-02cc605f-0ff5-4ec9-b43c-fa20a305a9df_640x640.png?v=1796257553",
    "priceText": "NT$89",
    "title": "骰子羊肺獎勵包",
    "tag": "狗狗零食",
    "spec": "單一羊肺 ・ 20 g",
    "moment": "還沒說「握手」，牠就把兩隻手都給你了。",
    "terms": "適合能正常咀嚼的狗狗。"
  },
  "venison": {
    "href": "https://furmosa.com/products/%E9%B9%BF%E8%80%B3%E5%B0%8F%E5%9A%BC%E5%8C%85-20g?variant=65432231838073&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=venison",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/exec-c0142bb5-d93c-414e-be3a-62a35038d862_640x640.png?v=1796257589",
    "priceText": "NT$99",
    "title": "鹿耳小嚼包",
    "tag": "狗狗零食",
    "spec": "單一鹿耳 ・ 20 g",
    "moment": "明明有自己的窩，啃鹿耳還是要靠著你的腳。",
    "terms": "須陪同。易吞食或咀嚼不便者不宜。"
  },
  "duo": {
    "href": "https://furmosa.com/products/%E9%9B%9E%E6%8E%92%E5%8A%A0%E8%A0%9F-%E5%8C%A0%E5%AF%B5-%E8%A0%9F%E5%80%8B%E8%A0%9F%E7%87%AD-%E8%81%AF%E5%90%8D%E7%8A%92%E8%B3%9E%E7%B5%84?utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=duo",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/furmosa-chicken-wax-yellow_640x640.png?v=1794412371",
    "priceText": "NT$399",
    "title": "雞排加蠟｜主寵犒賞組",
    "tag": "主寵一起",
    "spec": "雞霸 ＋ 珍奶蠟燭",
    "moment": "雞排給牠，珍奶蠟燭給你。你們今天都很乖。",
    "terms": "蠟燭供人使用，請遠離毛孩。",
    "options": [
      {
        "id": "65200876290425",
        "label": "牡丹"
      },
      {
        "id": "65200876323193",
        "label": "杜桑"
      },
      {
        "id": "65200876355961",
        "label": "經典迪奧"
      },
      {
        "id": "65200876388729",
        "label": "琥珀與薰衣草"
      }
    ]
  },
  "cynthia": {
    "href": "https://furmosa.com/products/cynthia-%E8%A5%BF%E4%BA%9E-%E5%8B%95%E7%89%A9%E6%BA%9D%E9%80%9A%E9%A0%90%E7%B4%84?utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=cynthia",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/cynthia-animal-communication-pink-hero_640x640.png?v=1793927861",
    "priceText": "NT$1,000 起",
    "title": "西亞｜動物溝通",
    "tag": "一對一",
    "spec": "即時線上或圖文",
    "moment": "平常都是你跟牠說心事，這次換牠說給你聽。",
    "terms": "先選方案與日期，再由 LINE 確認。"
  },
  "candle": {
    "href": "https://furmosa.com/products/%E7%8F%8D%E5%A5%B6%E9%80%A0%E5%9E%8B%E9%A6%99%E6%B0%9B%E8%A0%9F%E7%87%AD-tungcandle-%E8%A0%9F%E5%80%8B%E8%A0%9F%E7%87%AD?utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=candle",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/tungcandle-bubble-tea-yellow-cover_640x640.png?v=1794922881",
    "priceText": "NT$250",
    "title": "珍奶造型香氛蠟燭",
    "tag": "給飼主",
    "spec": "4 款香氣 ・ 單顆",
    "moment": "牠睡了，這杯珍奶留給終於坐下來的你。",
    "terms": "不含雞霸，蠟燭請遠離毛孩。",
    "options": [
      {
        "id": "65261965967737",
        "label": "牡丹"
      },
      {
        "id": "65261966000505",
        "label": "杜桑"
      },
      {
        "id": "65261966033273",
        "label": "經典迪奧"
      },
      {
        "id": "65261966066041",
        "label": "琥珀與薰衣草"
      }
    ]
  },
  "fly": {
    "href": "https://furmosa.com/products/duraforce-%E8%BF%B4%E5%8A%9B%E9%8F%A2-%E5%B0%8F?variant=65165729825145&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=fly",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/Untitled_design_-_2025-05-15T171800.947_640x640.png?v=1794350814",
    "priceText": "NT$415",
    "title": "DURAFORCE 迴力鏢",
    "tag": "狗狗陪玩",
    "spec": "小款 ・ 約 22 cm",
    "moment": "丟出去三次，牠叼回來兩次。第三次換你追。",
    "terms": "請陪玩，訂購前請先確認顏色。"
  },
  "cat": {
    "href": "https://furmosa.com/products/pink-purple-mesh-cat-toy?variant=65380821893497&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=cat",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/furmosa-mesh-pink-cover_640x640.png?v=1795883043",
    "priceText": "NT$39",
    "title": "雙頭羽毛咬咬彈力網",
    "tag": "貓咪陪玩",
    "spec": "粉紫 ・ 約 40 cm",
    "moment": "牠以為自己藏好了，屁股卻忍不住扭了兩下。",
    "terms": "請在旁陪玩，玩完記得收好。"
  },
  "hook": {
    "href": "https://furmosa.com/products/%E7%88%AC%E7%89%86%E8%81%96%E8%AA%95%E5%B0%8F%E5%8D%AF%E5%92%AA%E7%A3%81%E9%90%B5%E6%8E%9B%E5%8B%BE?variant=65344959119737&utm_source=line&utm_medium=oa&utm_campaign=xmas_2026&utm_content=hook",
    "photo": "https://cdn.shopify.com/s/files/1/0989/6316/1465/files/meowsew-christmas-cat-hook-cover_640x640.jpg?v=1795624826",
    "priceText": "NT$149",
    "title": "爬牆聖誕小卯咪磁鐵掛勾",
    "tag": "聖誕小物",
    "spec": "5 色 ・ 單個",
    "moment": "鑰匙給這隻掛，抱抱留給沙發上那隻。",
    "terms": "掛勾與禮盒分開販售。",
    "options": [
      {
        "id": "65344959119737",
        "label": "藕霧粉膚"
      },
      {
        "id": "65350553567609",
        "label": "夜空黯黑"
      },
      {
        "id": "65350553600377",
        "label": "奶霜米白"
      },
      {
        "id": "65350553633145",
        "label": "霧岩深灰"
      },
      {
        "id": "65350553665913",
        "label": "雲絮淺灰"
      }
    ]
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
const brand = {blue:'#174A83', red:'#A5242D', cream:'#FFF2BD', ink:'#242220'};
const cart = {type:'uri', label:'查看購物車', uri:'https://furmosa.com/cart'};
type OptionKey = 'duo' | 'candle' | 'hook';
function addAction(key:Exclude<Sku,'cynthia'>, option?:string, label='加入購物車') {
  const url = new URL(goods[key].href);
  const id = option ?? url.searchParams.get('variant');
  if (!id || !/^\d+$/.test(id)) throw new Error('加購商品缺少規格');
  // 同一網域的活動頁只對匹配的規格加一件，保留顧客原有購物車。
  url.searchParams.set('variant',id);
  url.searchParams.set('view','fm-xmas26');
  url.searchParams.set('fm_add',id);
  return {type:'uri', label, uri:url.href};
}
function brandButton(action:Action | typeof cart){
  return {type:'button', style:'primary', height:'md', color:brand.blue, flex:1, action};
}
function navLinks(detail?:typeof cart) {
  const links=detail?[detail,cart]:[cart];
  return box(links.map(action=>box([
    txt(action.label,{align:'center',color:brand.blue,size:'13px',weight:'bold'})
  ],{action,flex:1,paddingTop:'12px',paddingBottom:'12px'})),{layout:'horizontal'});
}
function cardBody(p:{tag:string;spec:string;title:string;moment:string;priceText:string;terms:string}) {
  const meta=box([
    box([txt(p.tag,{size:'12px',weight:'bold',color:'#553C00',align:'center'})],
      {backgroundColor:brand.cream,cornerRadius:'6px',paddingAll:'4px',paddingStart:'8px',paddingEnd:'8px',flex:0}),
    txt(p.spec,{size:'12px',color:'#52565C',align:'end',flex:1})
  ],{layout:'horizontal',spacing:'sm',alignItems:'center'});
  return box([
    meta,
    txt(p.title,{size:'18px',weight:'bold',color:brand.ink,margin:'8px'}),
    txt(p.moment,{size:'14px',color:'#46484E',margin:'5px'}),
    ...(p.terms?[txt(p.terms,{size:'12px',color:'#61646A',margin:'6px'})]:[]),
    box([],{flex:1}),
    txt(p.priceText,{size:'22px',weight:'bold',margin:'10px',color:brand.red})
  ],{paddingAll:'14px',paddingBottom:'10px'});
}
function product(key:Sku) {
  const p=goods[key];
  const detail={type:'uri',label:'商品詳情',uri:p.href};
  const action=key==='cynthia'?{...detail,label:'選方案與預約'}
    :key==='duo'||key==='candle'||key==='hook'
      ?post('choose-'+key,key==='hook'?'選顏色加入購物車':'選香氣加入購物車',key==='hook'?'選掛勾顏色':'選'+p.title+'的香氣')
      :addAction(key);
  return {
    type:'bubble',size:'kilo',
    hero:{type:'image',url:p.photo,size:'full',aspectRatio:'1:1',aspectMode:'fit',backgroundColor:'#FFFFFF',action:detail},
    body:cardBody(p),
    footer:box([brandButton(action),navLinks(key==='cynthia'?undefined:detail)],{paddingAll:'12px',paddingTop:'0px',paddingBottom:'5px'})
  };
}
function selectOption(key:OptionKey):Message {
  const p=goods[key];
  const prompt=key==='hook'?'點選顏色，加入購物車':'點選香氣，加入購物車';
  const detail={type:'uri',label:'商品詳情',uri:p.href};
  return flex(p.title+'｜'+prompt,{type:'bubble',size:'mega',
    body:box([
      txt(p.title,{weight:'bold',size:'lg'}),
      txt(p.priceText,{color:brand.red,weight:'bold',size:'xl',margin:'sm'}),
      txt(prompt,{size:'sm',margin:'sm'}),
      ...p.options.map(o=>box([
        txt(o.label,{weight:'bold',color:brand.blue,flex:1}),
        txt('＋ 加入',{size:'sm',weight:'bold',color:brand.blue,flex:0})
      ],{layout:'horizontal',alignItems:'center',paddingAll:'14px',margin:'8px',cornerRadius:'9px',
          backgroundColor:'#F0F5FB',action:addAction(key,o.id,o.label+'加入購物車')}))
    ],{paddingAll:'16px',paddingBottom:'0px'}),
    footer:box([navLinks(detail)],{paddingAll:'5px'})
  });
}
// 禮盒先選狗貓，掛勾須單獨選色，不隨盒加購。
function giftCard(size:'mega'|'kilo'){
  const g=story.gift;
  const buttons=pets.map(pet=>{
    const b=story.pets[pet];
    return brandButton(post(pet,b.button,b.say));
  });
  return {
    type:'bubble',size,direction:'ltr',
    hero:{type:'image',url:g.photo,aspectRatio:'1:1',aspectMode:'fit',size:'full'},
    body:cardBody({...g,spec:'狗狗紅盒 ・ 貓咪綠盒',terms:g.question}),
    footer:box([box(buttons,{layout:'horizontal',spacing:'sm'}),navLinks()],
      {paddingAll:'12px',paddingTop:'0px',paddingBottom:'5px'})
  };
}
function products(keys:ShelfItem[],title:string,full=false,pet?:Pet):Message {
  const solo=keys.length===1 && keys[0]==='gift';
  const m=solo
    ? flex(story.gift.title+'｜'+story.gift.question+' 送狗狗或送貓咪',giftCard('mega'))
    : flex(title+'｜'+keys.map(k=>k==='gift'?story.gift.title:goods[k].title).join('、'),
        {type:'carousel',contents:keys.map(k=>k==='gift'?giftCard('kilo'):product(k))});
  const other=pet==='C-dog'?'C-cat':'C-dog';
  const change=pet?[{type:'action' as const,action:post(other,story.pets[pet].switch,story.pets[other].say)}]:[];
  m.quickReply={items:[...change,chip('retry',story.retry),...(full?[]:[chip('all',story.all)])]};
  return m;
}

// 未匹配的事件沿用原本流程。只由已處理來源驗證的 LINE 回覆程式呼叫。
function christmasReply(data:string,hero='',now=Date.now()):Message[] | null {
  if(typeof data!=='string'||!data.startsWith(prefix)) return null;
  const pick=data.slice(prefix.length);
  if(![...choices,...pets,'all','retry','choose-duo','choose-candle','choose-hook'].includes(pick)) return null;
  if(!Number.isFinite(now)||now>=endMs) return [{type:'text',text:story.outOfSeason}];
  if(pick==='choose-duo') return [selectOption('duo')];
  if(pick==='choose-candle') return [selectOption('candle')];
  if(pick==='choose-hook') return [selectOption('hook')];
  if(pick==='retry') return [quiz(imageURL(hero)?hero:'')];
  if(pick==='C-dog' || pick==='C-cat'){
    const pet=story.pets[pick];
    return [{type:'text',text:pet.message},products(pet.items as Sku[],pet.bridge,false,pick)];
  }
  if(pick==='all') return [
    flex(story.collectionTitle,{type:'bubble',size:'mega',body:box([
      txt(story.collectionTitle,{size:'lg',weight:'bold',color:brand.blue}),
      txt(story.collectionIntro,{margin:'md'})
    ])}),
    products(list,'聖誕選物',true)
  ];
  const c=story.choices[pick as PickKey];
  // 一封短箋保留一個對話框，避開共用回覆程式按 LF 自動拆成多則的行為。
  const message:Message={type:'text',text:[c.type,c.story,c.tail].join('\u2028\u2028')};
  return [message,products(c.items as ShelfItem[],c.bridge)];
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
  return christmasReply(value, assetUrl('/line/events/xmas26-door.jpg'), now);
}

