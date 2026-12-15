import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { allowsExternalEffects } from '@/lib/external-effects';
import { inspectMenu, publishMenus } from './publish';
import targets from '@/config/deployment-targets.json';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control':'private, no-store', 'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; form-action 'self'" };
async function allowed() {
  if (!allowsExternalEffects({APP_ENV:process.env.APP_ENV, EXTERNAL_EFFECTS_MODE:process.env.EXTERNAL_EFFECTS_MODE})) return false;
  const session = await getCurrentUser();
  if (!session?.userId || session.role !== 'admin') return false;
  const user = await prisma.user.findUnique({where:{id:session.userId},select:{role:true}});
  return user?.role === 'admin';
}
function denied() { return new Response('Forbidden',{status:403,headers}); }
function failed(error: unknown) {
  const message = error instanceof Error && /^(LINE (GET|POST) \/[a-z0-9/-]+ HTTP \d{3}|[\u4e00-\u9fff]+( [a-zA-Z]+){0,2})$/.test(error.message)
    ? error.message : '請重新檢查發布狀態';
  return Response.json({message},{status:502,headers});
}
export async function GET() {
  if (!await allowed()) return denied();
  try {
    const previous = await inspectMenu();
    return new Response(`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>匠寵 LINE 選單</title><h1>匠寵 LINE 選單</h1><p>@furmosa 目前預設選單 ${previous}</p><p>驗證購物、訪客、會員及換罐四張選單後，將本週優惠改為 LINE 商品卡，並更新購物分頁及預設選單。保留舊版，不推播訊息。</p><form method="post"><input type="hidden" name="previous" value="${previous}"><button name="publish" value="20261214">驗證並套用 2026 年 12 月版</button></form></html>`, {headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
  } catch (e) { return failed(e); }
}
export async function POST(req: Request) {
  if (req.headers.get('origin') !== targets.production.origin || !await allowed()) return denied();
  const data = await req.formData();
  if (data.get('publish') !== '20261214') return denied();
  try {
    return Response.json(await publishMenus(String(data.get('previous'))),{headers});
  } catch (e) { return failed(e); }
}
