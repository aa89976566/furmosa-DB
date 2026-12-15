// First private-preview evidence snapshot. This is intentionally synthetic-only.
// It records what was actually checked and keeps real LINE/payment/multi-node work unverified.
export const firstMemberReleaseManifest = Object.freeze({
  schemaVersion: 1,
  phase: 'private-preview',
  commit: '18b6fe0968bbfb1e8344c436cb17e898e5647094',
  syntheticOnly: true,
  realSubjectsUsed: false,
  productionWrites: false,
  preview: Object.freeze({ state: 'READY', target: 'preview', productionDatabase: false }),
  suites: Object.freeze([
    Object.freeze({ name: 'member-private-preview',
      commit: '18b6fe0968bbfb1e8344c436cb17e898e5647094', passed: 540, failed: 0, skipped: 0 }),
    Object.freeze({ name: 'weekly-storefront-combined',
      commit: '4469a46e2cd346c3ad035be1c1880c889254653f', passed: 890, failed: 0, skipped: 0 }),
    Object.freeze({ name: 'release-gate',
      commit: '6ccd3e7e1880ba709f61ff4958863c15740f8435', passed: 18, failed: 0, skipped: 0 }),
  ]),
  evidence: Object.freeze([
    Object.freeze({ id: 'synthetic-unverified-session-denied', category: 'identity', status: 'passed' }),
    Object.freeze({ id: 'synthetic-rebind-old-owner-denied', category: 'ownership', status: 'passed' }),
    Object.freeze({ id: 'synthetic-four-channel-order-projection', category: 'orders', status: 'passed' }),
    Object.freeze({ id: 'synthetic-partial-full-refund-projection', category: 'refunds', status: 'passed' }),
    Object.freeze({ id: 'synthetic-duplicate-and-double-reversal-denied', category: 'replay', status: 'passed' }),
    Object.freeze({ id: 'synthetic-outage-fresh-retry', category: 'recovery', status: 'passed' }),
    Object.freeze({ id: 'private-browser-320-390-430', category: 'mobile', status: 'passed' }),
    Object.freeze({ id: 'three-file-private-rollback', category: 'rollback', status: 'passed' }),
    Object.freeze({ id: 'real-payment-callback-not-run', category: 'orders', status: 'unverified' }),
    Object.freeze({ id: 'multi-node-atomic-receipt-not-run', category: 'replay', status: 'unverified' }),
    Object.freeze({ id: 'real-line-safe-area-render-not-run', category: 'mobile', status: 'unverified' }),
  ]),
  approvals: Object.freeze([
    Object.freeze({ id: 'refund-points-restoration-policy', status: 'pending_approval' }),
    Object.freeze({ id: 'historic-guest-welcome-eligibility', status: 'pending_approval' }),
    Object.freeze({ id: 'weekly-five-pack-christmas-stacking', status: 'pending_approval' }),
    Object.freeze({ id: 'refunded-item-reorder-visibility', status: 'pending_approval' }),
  ]),
  rollback: Object.freeze({
    schemaChanged: false,
    migrationCreated: false,
    productionTouched: false,
    paths: Object.freeze([
      'docs/fm-member/08-first-manifest.mjs',
      'docs/fm-member/08-first-manifest.test.mjs',
      'docs/fm-member/08-regression.md',
    ]),
  }),
});
