import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma } from '@prisma/client';
import { updateCustomerRecordTx } from '@/lib/customers/create-customer';
import { mapCustomerLineBindingWriteError } from '@/lib/customers/line-binding-guard';

const normalized = {
  name: '測試會員',
  type: 'individual' as const,
  phone: '0912000000',
  email: 'member@example.test',
  address: null,
  lineUserId: `U${'a'.repeat(32)}`,
  lineDisplay: '測試 LINE',
  preferredShippingMethod: null,
  preferredCvsBrand: null,
  preferredCvsStoreId: null,
  preferredCvsStoreName: null,
  signupStore: null,
  storeId: null,
  storeName: null,
  pet: {
    petSpecies: null,
    petSpeciesOther: null,
    petName: null,
    petBreed: null,
    petAgeYears: null,
    petBirthday: null,
  },
};

function transactionClient(options: {
  conflict?: { id: string } | null;
  currentLineUserId?: string | null;
  onLookup?: () => void;
  onUpdate?: (args: unknown) => void;
}) {
  return {
    customer: {
      findUnique: async () => ({
        lineUserId: options.currentLineUserId === undefined
          ? normalized.lineUserId
          : options.currentLineUserId,
      }),
      findFirst: async () => {
        options.onLookup?.();
        return options.conflict ?? null;
      },
      update: async (args: unknown) => {
        options.onUpdate?.(args);
        return {
          id: 'target-member',
          customerId: 'furmosa-0001',
          name: normalized.name,
          phone: normalized.phone,
          address: null,
          preferredShippingMethod: null,
          preferredCvsBrand: null,
          preferredCvsStoreId: null,
          preferredCvsStoreName: null,
        };
      },
    },
  } as unknown as Prisma.TransactionClient;
}

test('HQ 編輯不得把另一會員的 LINE user ID 綁到目標會員', async () => {
  let updateCalls = 0;
  const tx = transactionClient({
    conflict: { id: 'other-member' },
    onUpdate: () => { updateCalls += 1; },
  });

  await assert.rejects(
    updateCustomerRecordTx(tx, 'target-member', normalized),
    /已綁定其他會員.*本人驗證/,
  );
  assert.equal(updateCalls, 0, '衝突時不得更新會員、權益或任何其他欄位');
});

test('保留目標會員原有 LINE user ID 時可正常更新，且查詢排除自己', async () => {
  let conflictQuery: unknown;
  let updateArgs: unknown;
  const tx = {
    customer: {
      findUnique: async () => ({ lineUserId: normalized.lineUserId }),
      findFirst: async (args: unknown) => {
        conflictQuery = args;
        return null;
      },
      update: async (args: unknown) => {
        updateArgs = args;
        return {
          id: 'target-member', customerId: 'furmosa-0001', name: normalized.name,
          phone: normalized.phone, address: null, preferredShippingMethod: null,
          preferredCvsBrand: null, preferredCvsStoreId: null, preferredCvsStoreName: null,
        };
      },
    },
  } as unknown as Prisma.TransactionClient;

  await updateCustomerRecordTx(tx, 'target-member', normalized);

  assert.deepEqual(conflictQuery, {
    where: { lineUserId: normalized.lineUserId, id: { not: 'target-member' } },
    select: { id: true },
  });
  const data = (updateArgs as { data: Record<string, unknown> }).data;
  assert.equal(data.lineUserId, normalized.lineUserId);
  for (const protectedField of ['totalSpent', 'hasActiveSubscription', 'tags', 'pointsLedger', 'rewardRedemptions']) {
    assert.equal(protectedField in data, false, `不得修改權益欄位 ${protectedField}`);
  }
});

test('未綁定會員維持未綁定時不需查詢衝突，仍可保存其他合法欄位', async () => {
  let lookupCalls = 0;
  let updateCalls = 0;
  const tx = transactionClient({
    currentLineUserId: null,
    onLookup: () => { lookupCalls += 1; },
    onUpdate: () => { updateCalls += 1; },
  });

  await updateCustomerRecordTx(tx, 'target-member', { ...normalized, lineUserId: null });

  assert.equal(lookupCalls, 0);
  assert.equal(updateCalls, 1);
});

test('HQ 不得替未綁定會員直接新增 LINE 綁定', async () => {
  let updateCalls = 0;
  const tx = transactionClient({
    currentLineUserId: null,
    onUpdate: () => { updateCalls += 1; },
  });

  await assert.rejects(
    updateCustomerRecordTx(tx, 'target-member', normalized),
    /本人驗證與專用換綁流程/,
  );
  assert.equal(updateCalls, 0);
});

test('HQ 不得直接解除或更換既有 LINE 綁定', async () => {
  for (const nextLineUserId of [null, `U${'b'.repeat(32)}`]) {
    let updateCalls = 0;
    const tx = transactionClient({ onUpdate: () => { updateCalls += 1; } });

    await assert.rejects(
      updateCustomerRecordTx(tx, 'target-member', { ...normalized, lineUserId: nextLineUserId }),
      /本人驗證與專用換綁流程/,
    );
    assert.equal(updateCalls, 0);
  }
});

test('並行或未來唯一鍵衝突都轉為 fail-closed 重試訊息', () => {
  assert.match(mapCustomerLineBindingWriteError({ code: 'P2034' }).message, /重新載入後再試/);
  assert.match(mapCustomerLineBindingWriteError({ code: 'P2002' }).message, /已綁定其他會員/);
  const original = new Error('unrelated');
  assert.equal(mapCustomerLineBindingWriteError(original), original);
});
