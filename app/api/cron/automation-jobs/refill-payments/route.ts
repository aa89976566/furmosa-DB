import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { processPreviewRefillPayments } from '@/lib/refill/preview-payment-reconciliation';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Deliberately separate from the LINE delivery worker and unscheduled by default.
export async function POST(req: Request) {
  if (!process.env.CRON_SECRET?.trim() || !authorizeCronRequest(req)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  try {
    const result = await processPreviewRefillPayments();
    if (!result) return NextResponse.json({ ok: false, disabled: true }, { status: 404 });
    const ok = result.errors === 0;
    return NextResponse.json({ ok, ...result }, { status: ok ? 200 : 503 });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
