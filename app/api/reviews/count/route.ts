import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { countReviewInbox, reviewInboxTotal } from '@/lib/reviews/inbox';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

// Read only: use the same HQ session and queue predicates as the review page.
export async function GET() {
  if (!await getCurrentUser()) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  }
  try {
    return NextResponse.json({ total: reviewInboxTotal(await countReviewInbox()) }, { headers });
  } catch {
    return NextResponse.json({ error: 'Review count unavailable' }, { status: 503, headers });
  }
}
