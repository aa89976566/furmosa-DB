import { NextResponse } from 'next/server';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { pickupEntryEnabled } from '@/lib/refill/pickup-points';
import { redeemJarCode } from '@/lib/jar-exchange/redeem-code';
import { toRefillHttp } from '@/lib/refill/errors';
import { getMemberStorePointsBalance } from '@/lib/jar-exchange/store-points';
import { prisma } from '@/lib/prisma';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!pickupEntryEnabled()) return new NextResponse(null, { status: 404 });
  try {
    const { id } = await params;
    const body = await req.json().catch(() => null);
    const customer = await requireRefillCustomer(typeof body?.idToken === 'string' ? body.idToken : '');
    if (typeof body?.serial !== 'string' || !/^\d{8}$/.test(body.serial)) {
      return NextResponse.json({ error: '請輸入罐底的 8 位數字。' }, { status: 400 });
    }
    const result = await redeemJarCode(customer.customerId, body.serial, { refillOrderId: id });
    if (!result.ok) {
      return NextResponse.json({
        error: result.error, alreadyCredited: result.alreadyCredited,
        balance: result.alreadyCredited ? await getMemberStorePointsBalance(prisma, customer.customerId) : undefined,
      }, { status: result.status });
    }
    return NextResponse.json({ pointsEarned: result.pointsEarned, balance: result.balanceAfter });
  } catch (error) {
    const { status, body } = toRefillHttp(error);
    return NextResponse.json(body, { status });
  }
}
