import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const memberQuerySource = readFileSync(new URL('../../../app/liff/register/member-query.tsx', import.meta.url), 'utf8');
const memberReturnSource = readFileSync(new URL('../../../app/liff/register/member-return.ts', import.meta.url), 'utf8');
const registerClientSource = readFileSync(
  new URL('../../../app/liff/register/register-client.tsx', import.meta.url),
  'utf8',
);
const linePetFieldsSource = readFileSync(
  new URL('../../../app/liff/register/line-pet-fields.tsx', import.meta.url),
  'utf8',
);
const routeSource = readFileSync(
  new URL('../../../app/api/line/liff/register/route.ts', import.meta.url),
  'utf8',
);
const liffCustomerSource = readFileSync(new URL('../liff-customer.ts', import.meta.url), 'utf8');
const storeRouteUrl = new URL('../../../app/api/line/liff/store/route.ts', import.meta.url);
const storeRouteSource = existsSync(storeRouteUrl) ? readFileSync(storeRouteUrl, 'utf8') : '';
const sharedPetFieldsSource = readFileSync(
  new URL('../../../components/customers/pet-profile-fields-block.tsx', import.meta.url),
  'utf8',
);

const retiredFields = ['petBreed', 'petAgeYears', 'petBirthday'];

test('LINE LIFF registration renders and submits only the minimal pet fields', () => {
  assert.match(registerClientSource, /<LinePetFields \/>/);
  assert.doesNotMatch(registerClientSource, /PetProfileFieldsBlock/);
  assert.doesNotMatch(linePetFieldsSource, /name="petSpecies"/);
  assert.doesNotMatch(linePetFieldsSource, /name="petSpeciesOther"/);
  assert.match(linePetFieldsSource, /name="petName"/);
  assert.match(registerClientSource, /name="signupStore"/);
  assert.match(registerClientSource, /合作店家（必填）/);

  for (const field of retiredFields) {
    assert.equal(registerClientSource.includes(field), false, `register client still uses ${field}`);
    assert.equal(linePetFieldsSource.includes(field), false, `LINE fields still render ${field}`);
  }
});

test('LINE LIFF registration detects existing members before rendering the form', () => {
  assert.match(memberQuerySource, /requestDashboard\(idToken, request.signal\)/);
  assert.match(readFileSync(new URL('../profile-launch.ts', import.meta.url), 'utf8'), /fetch\('\/api\/line\/liff\/me'/);
  assert.match(registerClientSource, /useMemberDashboard\(idToken\)/);
  assert.match(registerClientSource, /if \(dashboard\.registered && \(dashboard\.hasStoreBinding \|\| dashboard\.storeName \|\| dashboard\.storeUnavailable\)\) \{\s*return <ExistingMember/);
  assert.match(registerClientSource, /我的會員資料/);
  assert.match(registerClientSource, /需要更換合作店家時，請聯絡原店或匠寵/);
});

test('LINE registration persists a valid partner store for new members', () => {
  assert.match(routeSource, /isSignupStoreId/);
  assert.match(routeSource, /signupStore/);
  assert.match(liffCustomerSource, /signupStore: input\.signupStore \?\? null/);
});

test('successful LINE registration returns directly to its originating chat and keeps non-chat navigation inside LINE', () => {
  assert.match(registerClientSource, /const intent = memberEntry\(useSearchParams\(\)\)/);
  assert.match(memberReturnSource, /next === 'enter_code' \|\| next === 'savings'/);
  assert.match(registerClientSource, /next: intent \?\? undefined/);
  assert.doesNotMatch(registerClientSource, /returnPath\.startsWith\('\/liff\/'\)/);
  assert.match(memberReturnSource, /path === memberEntries\.refill\.path/);
  assert.match(registerClientSource, /window\.location\.replace\(destination\.path\);\s*return;/);
  assert.match(registerClientSource, /liff\.isInClient\(\)/);
  assert.match(registerClientSource, /context\?\.type === 'utou'/);
  assert.match(registerClientSource, /liff\.closeWindow\(\)/);
  assert.match(registerClientSource, /liff\.openWindow\(\{ url: FURMOSA_OFFICIAL_LINE_CHAT_URL, external: false \}\)/);
  assert.match(registerClientSource, /liff\.getOS\(\)/);
  assert.match(registerClientSource, /os === 'ios' \|\| os === 'android'/);
  assert.match(registerClientSource, /autoCloseScheduledRef\.current/);
  assert.match(registerClientSource, /nextReturnMode === 'line' && !autoCloseScheduledRef\.current/);
  assert.match(registerClientSource, /window\.setTimeout\(returnToOfficialLineChat, 1200\)/);
  assert.match(registerClientSource, /window\.clearTimeout\(autoCloseTimerRef\.current\)/);
});

test('existing members continue to the requested LIFF page without seeing registration again', () => {
  assert.match(registerClientSource, /<ExistingMember dashboard=\{dashboard\} intent=\{intent\} \/>/);
  assert.match(registerClientSource, /if \(destination\) window\.location\.replace\(destination\.path\)/);
  assert.match(registerClientSource, /href=\{destination\.path\}/);
});

test('existing members missing a store can complete it once and return to refill', () => {
  assert.match(registerClientSource, /if \(dashboard\.registered\) return <MissingStoreForm/);
  assert.match(registerClientSource, /<MissingStoreForm/);
  assert.match(registerClientSource, /fetch\('\/api\/line\/liff\/store'/);
  assert.match(registerClientSource, /補上合作店家/);
  assert.match(registerClientSource, /memberEntries\[intent \?\? 'refill'\]/);
  assert.match(registerClientSource, /if \(res\.ok && data\.ok\) return window\.location\.replace\(destination\.path\)/);
  assert.match(storeRouteSource, /completeMissingLineCustomerStore/);
  assert.match(liffCustomerSource, /export async function completeMissingLineCustomerStore/);
  assert.match(liffCustomerSource, /storeId: null/);
  assert.match(liffCustomerSource, /signupStore: null/);
  assert.match(liffCustomerSource, /updateMany/);
  assert.doesNotMatch(storeRouteSource, /appointment|美容/);
});

test('an expired LINE login offers one clear reconnect action instead of a raw English error', () => {
  assert.match(memberQuerySource, /status === 401/);
  assert.match(memberQuerySource, /LINE 登入已過期，請重新連線後再儲存/);
  assert.match(memberQuerySource, /重新連線 LINE/);
  assert.match(memberQuerySource, /liff\.logout\(\)/);
  assert.match(memberQuerySource, /window\.location\.replace\(reconnectPath\)/);
});

test('store binding keeps expected guidance but never reflects unexpected internal errors', () => {
  assert.match(liffCustomerSource, /export class LineCustomerInputError extends Error/);
  assert.match(storeRouteSource, /error instanceof LineCustomerInputError/);
  assert.match(storeRouteSource, /\/IdToken expired\/i/);
  assert.match(storeRouteSource, /\{ error: 'IdToken expired\.' \}, \{ status: 401 \}/);
  assert.match(storeRouteSource, /unexpected store binding failure/);
  assert.match(storeRouteSource, /無法儲存合作店家，請稍後再試/);
  assert.doesNotMatch(
    storeRouteSource,
    /error instanceof Error \? error\.message : '無法儲存合作店家'/,
  );
});

test('first-time LIFF registration continues in chat with the registered main menu', () => {
  assert.match(routeSource, /if \(result\.isNew && !resumeInLiff\)/);
  assert.match(routeSource, /pushLineMessages\(/);
  assert.match(routeSource, /result\.lineUserId/);
  assert.match(routeSource, /buildMainMenuMessages\(\{/);
  assert.match(routeSource, /registered: true/);
  assert.match(routeSource, /加入完成！已經幫你把 LINE 和匠寵會員連在一起了。想先去哪裡？/);
  assert.match(routeSource, /runAfterReply\(/);
});

test('registration entered from serial redemption resumes with the serial prompt', () => {
  assert.match(routeSource, /next\?: string/);
  assert.match(routeSource, /const nextIntent = body\.next === 'enter_code' \? 'enter_code' : null/);
  assert.match(routeSource, /nextIntent === 'enter_code'/);
  assert.match(routeSource, /buildEnterCodePromptMessages\(\)/);
});

test('successful LINE registration keeps official-chat navigation separate from registration', () => {
  const closeButton = registerClientSource.match(
    /<Button\s+type="button"[^>]*onClick=\{returnToOfficialLineChat\}[^>]*>\s*回到匠寵 LINE 對話\s*<\/Button>/s,
  );
  assert.ok(closeButton, 'manual LINE close button is missing or can submit the form');
  assert.doesNotMatch(closeButton[0], /onSubmit|fetch|\/api\/line\/liff\/register/);
  assert.match(registerClientSource, /FURMOSA_OFFICIAL_LINE_CHAT_URL/);
  assert.match(registerClientSource, /returnMode === 'desktop' \? '_blank' : undefined/);
  assert.match(registerClientSource, /開啟 LINE 匠寵對話/);
  assert.match(registerClientSource, /開啟匠寵官方帳號/);

  const closeHandler = registerClientSource.match(
    /function returnToOfficialLineChat\(\) \{([\s\S]*?)\n  \}/,
  );
  assert.ok(closeHandler, 'LIFF close handler is missing');
  assert.doesNotMatch(closeHandler[1], /fetch|onSubmit|\/api\/line\/liff\/register/);
});

test('official LINE URL is isolated from server-only brand link configuration', () => {
  const officialLineSource = readFileSync(new URL('../official-line.ts', import.meta.url), 'utf8');
  assert.equal(
    officialLineSource.trim(),
    "export const FURMOSA_OFFICIAL_LINE_URL = 'https://line.me/R/ti/p/@902rkfzv';\nexport const FURMOSA_OFFICIAL_LINE_CHAT_URL =\n  'https://line.me/R/oaMessage/%40902rkfzv/';",
  );
  assert.doesNotMatch(registerClientSource, /brand-links/);
  assert.doesNotMatch(officialLineSource, /process\.env|import /);
});

test('LINE registration uses the branded single-column form and a single success state', () => {
  assert.match(registerClientSource, /title="匠寵會員" variant="sunny"/);
  assert.match(registerClientSource, /約 30 秒/);
  assert.match(registerClientSource, /嗨！先告訴我怎麼稱呼你？/);
  assert.match(registerClientSource, /完成並回到 LINE/);
  assert.match(registerClientSource, /if \(status\.type === 'ok'\) \{\s*return \(/);
  assert.match(registerClientSource, /已加入匠寵會員/);
  assert.doesNotMatch(registerClientSource, /會員資料已更新/);
  assert.match(registerClientSource, /if \(!data\.isNew\) return retry\(\)/);
  assert.match(routeSource, /registerOnly: true/);
  assert.match(registerClientSource, /正在帶您回到 LINE…/);
  assert.doesNotMatch(registerClientSource, />已完成</);
  assert.doesNotMatch(registerClientSource, /status\.type === 'ok' \? '已完成'/);
  assert.match(registerClientSource, /\/line\/refill\/intro-products\.png/);
  assert.doesNotMatch(registerClientSource, /member-register-bath-dog|\/洗完澡|預約美容/);
});

test('optional pet name remains mounted in an accessible mobile disclosure without species questions', () => {
  assert.match(linePetFieldsSource, /<details/);
  assert.match(linePetFieldsSource, /<summary/);
  assert.match(linePetFieldsSource, /毛孩資料（選填）/);
  assert.match(linePetFieldsSource, /毛孩名字/);
  assert.match(linePetFieldsSource, /h-12/);
  assert.doesNotMatch(linePetFieldsSource, /種類|PET_SPECIES_OPTIONS|sm:grid-cols-2/);
});

test('LINE registration route accepts legacy extras without reading their values', () => {
  for (const field of retiredFields) {
    assert.equal(routeSource.includes(`body.${field}`), false, `route still reads ${field}`);
    assert.match(routeSource, new RegExp(`${field}: null`));
  }
});

test('existing LINE customer updates preserve retired profile fields', () => {
  const updateMatch = liffCustomerSource.match(
    /await tx\.customer\.update\(\{[\s\S]*?data:\s*\{([\s\S]*?)\n\s*\},\n\s*\}\);/,
  );
  assert.ok(updateMatch, 'could not locate existing customer update data');
  const updateData = updateMatch[1];

  assert.doesNotMatch(updateData, /\.\.\./, 'existing update data must not use object spread');
  for (const field of retiredFields) {
    assert.equal(updateData.includes(field), false, `existing update still writes ${field}`);
  }
  assert.equal(
    updateData.includes('signupStore'),
    false,
    'repeat registration must not silently move an existing member to another store',
  );

  for (const field of ['name', 'phone', 'lineUserId', 'lineDisplay', 'petSpecies', 'petSpeciesOther', 'petName']) {
    assert.match(updateData, new RegExp(`\\b${field}\\b`), `existing update lost ${field}`);
  }
});

test('new LINE customers initialize retired profile fields as null', () => {
  for (const field of retiredFields) {
    assert.match(liffCustomerSource, new RegExp(`${field}: null`));
  }
});

test('shared HQ pet profile component remains available and unchanged in scope', () => {
  assert.match(sharedPetFieldsSource, /name="petAgeYears"/);
  assert.match(sharedPetFieldsSource, /name="petBirthday"/);
});
