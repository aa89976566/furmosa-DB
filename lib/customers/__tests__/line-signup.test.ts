import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Prisma } from '@prisma/client';
import { assertNewLineSignup, rejectLineBinding } from '../line-signup';

function fakeTx(rows: unknown[], check?: (values: unknown[]) => void) {
  return { $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
    assert.match(sql.join('?'), /SELECT EXISTS/);
    assert.doesNotMatch(sql.join('?'), /U-test|0900000000|INSERT|UPDATE|DELETE/);
    check?.(values);
    return rows;
  } } as unknown as Pick<Prisma.TransactionClient, '$queryRaw'>;
}

test('HQ refuses even empty or forged LINE IDs', () => {
  for (const lineUserId of ['', ' ', 'U-test']) {
    assert.throws(() => rejectLineBinding({ lineUserId }), /本人/);
  }
  rejectLineBinding({});
  rejectLineBinding({ lineUserId: null });
});

test('both HQ actions are unlinked and the edit writer omits managed fields', () => {
  const source = (path: string) => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
  for (const page of ['customers', 'jar-exchange']) {
    const code = source('app/(main)/' + page + '/actions.ts');
    assert.match(code, /await createUnlinkedCustomerRecord\(input\)/);
    assert.doesNotMatch(code, /\bcreateCustomerRecord\(/);
  }
  const writer = source('lib/customers/create-customer.ts');
  const update = writer.split('return prisma.customer.update({')[1].split('select:')[0];
  assert.doesNotMatch(update, /lineUserId|lineDisplay|signupStore|storeId|storeName|petBreed/);
  assert.match(update, /phone: f.phone/);
  assert.doesNotMatch(source('components/customers/customer-form.tsx'), /lineUserId|name="lineDisplay"/);
});

test('local and international Taiwan mobiles check both forms without granting access', async () => {
  for (const phone of ['0900-000-000', '+886 900 000 000', '886900000000', '+886 (0) 900000000']) {
    let checked = false;
    await assertNewLineSignup(fakeTx([{ conflict: false }], values => {
      assert.deepEqual(values, ['U-test', '0900000000', '0900000000', '886900000000', '8860900000000']);
      checked = true;
    }), 'U-test', phone);
    assert.equal(checked, true);
  }
});

test('missing, conflicting or ambiguous results fail closed on every retry', async () => {
  for (const rows of [[], [{}], [{ conflict: true }], [{ conflict: false }, { conflict: false }]]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(assertNewLineSignup(fakeTx(rows), 'U-test', null), /本人/);
    }
  }
});

test('invalid input cannot start a lookup and phone-free LIFF still checks LINE ownership', async () => {
  const tx = fakeTx([{ conflict: false }], () => assert.fail('unexpected query'));
  await assert.rejects(assertNewLineSignup(tx, ' ', null), /本人/);
  await assert.rejects(assertNewLineSignup(tx, 'U-test', '123'), /本人/);
  await assertNewLineSignup(fakeTx([{ conflict: false }], values => {
    assert.deepEqual(values, ['U-test', '', '', '', '']);
  }), 'U-test', null);
});
