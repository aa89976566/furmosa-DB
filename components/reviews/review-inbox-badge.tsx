import { unstable_noStore as noStore } from 'next/cache';
import { countReviewInbox, reviewInboxTotal } from '@/lib/reviews/inbox';
import { ReviewCountIndicator } from './review-count-provider';

export async function ReviewInboxBadge() {
  noStore();
  let total: number | null = null;
  try {
    total = reviewInboxTotal(await countReviewInbox());
  } catch { /* The client can recover through the authenticated count endpoint. */ }
  return <ReviewCountIndicator initialTotal={total} />;
}
