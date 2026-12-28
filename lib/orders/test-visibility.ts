import type { Prisma } from '@prisma/client';

// Read-only segregation. Never infer a fixture from free-text mentions of 試用 or 測試.
const markers = ['OMS-TEST-', '#OMS-TEST-', 'PREVIEW-', 'TEST-', '#TEST-', 'E2E-'];
export const testOrderWhere: Prisma.OrderWhereInput = {
  OR: [
    { id: { startsWith: 'oms-fixture-' } },
    ...markers.map(startsWith => ({ orderNumber: { startsWith } })),
    ...markers.map(startsWith => ({ externalOrderName: { not: null, startsWith } })),
    { customer: { is: { name: { in: ['test', 'Test 99', '系統測試', '測試同步', 'Preview 驗收客戶'], mode: 'insensitive' } } } },
    { merchant: { is: { name: { in: ['test', '匠寵換罐測試店'], mode: 'insensitive' } } } },
    { merchant: { is: { name: { startsWith: '庫存流程驗收專用店家' } } } },
    { items: { some: { productName: { equals: 'test', mode: 'insensitive' } } } },
    { source: 'line', note: { not: null, equals: 'test', mode: 'insensitive' } },
  ],
};
export const operationalOrderWhere: Prisma.OrderWhereInput = { NOT: testOrderWhere };
