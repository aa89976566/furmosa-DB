import { FURMOSA_OFFICIAL_LINE_CHAT_URL, FURMOSA_OFFICIAL_LINE_URL } from '../official-line.ts';
import type { LineReplyMessage } from '../reply';

export const answers = ['A', 'B', 'C', 'D'] as const;
export type Answer = typeof answers[number];
export const keyword = '毛孩默契';
export const marker = 'fm:petquiz:1:';
export const choices = {
  A: { label: '撲上來', title: '本人比雞排香', line: '鞋子還沒脫，牠已經把今天欠的抱抱一次討完。' },
  B: { label: '先聞外帶', title: '外帶袋才是本命', line: '你把雞排從左手換到右手，牠的頭也跟著轉。' },
  C: { label: '霸著沙發', title: '沙發才是牠家', line: '牠往旁邊挪了兩公分。這已經是牠最大的誠意。' },
  D: { label: '往門外衝', title: '換你陪牠加班', line: '你才剛下班，牠的散步班表正要開始。' },
};

export const addFriend = FURMOSA_OFFICIAL_LINE_URL;
const chat = (words: string) => FURMOSA_OFFICIAL_LINE_CHAT_URL + '?' + encodeURIComponent(words);
export const entryUrl = chat(keyword);
const share = (copy: string) => 'https://line.me/R/share?text=' + encodeURIComponent(copy);
export function inviteUrl(code: string) {
  return share('你每次都說牠最愛你，敢不敢猜一下？😏\n我一開門，牠第一件事會做什麼？\n我選好了，換你猜。點開按「送出」就能玩 👇\n' + chat('我來猜 ' + code));
}

const ink = '#292116';
const gold = '#FFCF37';
const milk = '#FFF9EC';
const accent = '#90401E';
type Part = Record<string, unknown>;
const note = (text: string, size = 'sm', color = ink, bold = false): Part =>
  ({ type: 'text', text, size, color, wrap: true, ...(bold ? { weight: 'bold' } : {}) });
const tap = (label: string, key: string, displayText: string) =>
  ({ type: 'postback', label, data: marker + key, displayText });
const link = (label: string, uri: string) => ({ type: 'uri', label, uri });
const row = (contents: Part[]): Part => ({ type: 'box', layout: 'horizontal', spacing: 'sm', contents: contents.map(item => ({ ...item, flex: 1 })) });
const action = (a: ReturnType<typeof tap> | ReturnType<typeof link>, primary = false): Part => ({
  type: 'box', layout: 'vertical', action: a, flex: 0, paddingTop: '13px', paddingBottom: '13px',
  paddingStart: '3px', paddingEnd: '3px', cornerRadius: '12px', backgroundColor: primary ? gold : '#F3E9D7',
  contents: [{ ...note(a.label, 'sm', ink, true), align: 'center', wrap: false, adjustMode: 'shrink-to-fit' }],
});

function card(tag: string, title: string, body: Part[], buttons: Part[], photo?: string): LineReplyMessage {
  const box: Part = { type: 'box', layout: 'vertical', backgroundColor: milk, paddingAll: '18px', spacing: 'md',
    contents: [note('FURMOSA   /   ' + tag, 'xs', accent, true), note(title, 'xl', ink, true), ...body, ...buttons] };
  // Center crop only the photo portion of the approved 4:5 image. The question and hit areas are native text.
  return { type: 'flex', altText: '匠寵｜' + title, contents: {
    type: 'bubble', size: 'mega',
    ...(photo ? { hero: { type: 'image', url: photo, size: 'full', aspectRatio: '4:3', aspectMode: 'cover', gravity: 'center' } } : {}),
    body: box,
  } };
}

export function question(photo: string, code?: string) {
  const option = (pick: Answer) => {
    const label = pick + '  ' + choices[pick].label;
    return action(tap(label, code ? 'guess:' + code + ':' + pick : 'make:' + pick,
      (code ? '我猜 ' : '我選 ') + label), true);
  };
  return card(code ? '朋友出題' : '毛孩默契考', code ? '你有多懂朋友家的牠？' : '誰最懂我家這隻？', [
    note(code ? '朋友一開門，牠會先做什麼？' : '你一開門，牠會先做什麼？'),
    note(code ? '只能猜一次。選好就揭曉！' : '先選答案，再傳給那個自稱很懂牠的人。', 'xs', '#6E5744'),
  ], [row([option('A'), option('B')]), row([option('C'), option('D')])], photo);
}

export function hostCard(pick: Answer, code: string, scores?: { played: number; correct: number }) {
  const c = choices[pick];
  return card('出題人限定', c.title, [
    note('你選了 ' + pick + '  ' + c.label, 'sm', accent, true), note(c.line),
    note(scores ? scores.played + ' 人作答，' + scores.correct + ' 人猜中。' : '邀請裡沒有答案，放心傳給家人或朋友。', 'sm', ink, true),
    note('同一個選項會沿用原本的戰績。', 'xs', '#6E5744'),
  ], [
    action(link('傳給朋友猜', inviteUrl(code)), true),
    row([action(tap('看戰績', 'score:' + code, '看戰績')), action(tap('重新出題', 'new', '重新出題'))]),
    action(link('加匠寵好友', addFriend)),
  ]);
}

export function reveal(pick: Answer, actual: Answer, code: string, again = false) {
  const correct = pick === actual;
  const c = choices[actual];
  const brag = correct ? '被我猜中了！換你，先別偷看答案 👀' : '我居然猜錯。你有比我懂牠嗎？';
  const relay = share(brag + '\n飼主一開門，這隻毛孩會先做什麼？\n點開按「送出」來猜 👇\n' + chat('我接力 ' + code));
  return card(again ? '第一次的答案' : '毛孩默契考', correct ? '猜中了！是自己人。' : '猜錯啦，牠藏得很好。', [
    note('你猜 ' + pick + '  ' + choices[pick].label, 'sm', '#6E5744'),
    note('朋友選 ' + actual + '  ' + c.label, 'lg', accent, true), note(c.line),
  ], [
    action(tap('換我出題', 'new', '換我出題'), true),
    action(link('傳戰績，揪下一個猜', relay)),
    action(link('加匠寵好友', addFriend)),
  ]);
}

export function invalidInvite(self = false) {
  return card('毛孩默契考', self ? '這題是你出的啦！' : '這個邀請打不開', [
    note(self ? '傳給朋友，看看誰最懂牠。自己的答案不列入戰績。' : '請朋友重傳邀請，或自己出一題。'),
  ], [action(tap('我要出題', 'new', '我要出題'), true)]);
}
