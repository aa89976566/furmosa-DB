import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const clientSource = readFileSync(
  new URL('../../../app/liff/refill/refill-client.tsx', import.meta.url),
  'utf8',
);
const orderRouteSource = readFileSync(
  new URL('../../../app/api/refill/orders/route.ts', import.meta.url),
  'utf8',
);
const schemaSource = readFileSync(
  new URL('../../../prisma/schema.prisma', import.meta.url),
  'utf8',
);
const posDetailSource = readFileSync(
  new URL('../../../app/pos/refill/[id]/page.tsx', import.meta.url),
  'utf8',
);

describe('LINE 換罐預購流程契約', () => {
  it('以會員綁定店家與換罐品項預購，不再要求美容預約', () => {
    assert.doesNotMatch(clientSource, /美容預約|appointmentId|selectedBooking|bookings/);
    assert.match(clientSource, /flavours/);
    assert.match(clientSource, /selectedFlavourId/);
    assert.match(clientSource, /requestedFlavourId/);
    assert.match(clientSource, /綁定店家/);
  });

  it('建立訂單必須提交預購品項，而不是美容預約', () => {
    assert.match(orderRouteSource, /requestedFlavourId/);
    assert.doesNotMatch(orderRouteSource, /請選擇美容預約/);
  });

  it('訂單保留預購品項且相容既有美容預約資料', () => {
    assert.match(schemaSource, /requestedFlavourId\s+String\?/);
    assert.match(schemaSource, /appointmentId\s+String\?/);
  });

  it('POS 在交付前就能看見客人預購的品項', () => {
    assert.match(posDetailSource, /預購品項/);
    assert.match(posDetailSource, /requestedItem/);
  });
});
