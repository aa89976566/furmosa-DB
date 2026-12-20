'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/prisma';
import {
  filterValidJarCodes,
  generateJarCode,
  isValidJarCodeFormat,
  newJarBatchNo,
  normalizeJarCode,
} from '@/lib/jar-exchange/codes';
import { appendPointsLedger } from '@/lib/jar-exchange/points';
import { getMemberStorePointsBalance, resolveMemberPointsStore } from '@/lib/jar-exchange/store-points';
import { redeemJarCode } from '@/lib/jar-exchange/redeem-code';
import { redeemRewardForCustomer } from '@/lib/jar-exchange/redeem-reward';
import { ensureJarExchangeService, syncCustomerServices } from '@/lib/jar-exchange/services';
import { DEFAULT_BATCH_SIZE } from '@/lib/jar-exchange/print-labels';
import { pushLineText } from '@/lib/line/push';
import {
  createCustomerRecord,
  type CustomerCreateInput,
} from '@/lib/customers/create-customer';
import { parsePetFieldsFromFormData } from '@/lib/customers/pet-fields';
import { createHash } from 'node:crypto';
import { getCurrentUser } from '@/lib/auth';
import { voidAvailableJarCode } from '@/lib/jar-exchange/code-management';
import {
  canAdjustMemberPoints,
  formatManualPointsNote,
  parseManualPointsInput,
} from '@/lib/jar-exchange/manual-points';
import {
  isTestJarMember,
  JAR_LINE_CAMPAIGN_RECIPIENT_ENTITY,
  JAR_LINE_CAMPAIGN_RUN_ENTITY,
} from '@/lib/jar-exchange/member-campaign';

function revalidateJar() {
  revalidatePath('/jar-exchange/members');
  revalidatePath('/jar-exchange/manage');
  revalidatePath('/customers');
  revalidatePath('/dashboard');
}

export async function generateJarCodesBatch(
  count = DEFAULT_BATCH_SIZE,
  batchNo?: string,
): Promise<
  | { ok: true; count: number; batchNo: string; codes: string[] }
  | { ok: false; error: string }
> {
  try {
    const n = Math.min(Math.max(Math.floor(count), 1), 500);
    const batch = batchNo?.trim() || newJarBatchNo();

    const seen = new Set<string>();
    let created = 0;
    let rounds = 0;

    // 批量寫入 + skipDuplicates，避免逐筆查詢逾時
    while (created < n && rounds < 8) {
      rounds++;
      const room = n - created;
      const candidates: string[] = [];
      // 僅產生本次還需要的數量（外加少量候選以應付 DB 重複略過）
      const poolSize = room + Math.min(20, room);
      while (candidates.length < poolSize) {
        const c = generateJarCode();
        if (!seen.has(c) && isValidJarCodeFormat(c)) {
          seen.add(c);
          candidates.push(c);
        }
      }

      const toInsert = filterValidJarCodes(candidates).slice(0, room);
      if (toInsert.length === 0) continue;

      const result = await prisma.jarCode.createMany({
        data: toInsert.map((code) => ({
          code,
          batchNo: batch,
          pointValue: 1,
          status: 'unused',
        })),
        skipDuplicates: true,
      });
      created += result.count;
    }

    if (created === 0) {
      return { ok: false, error: '無法產生序號，請稍後再試' };
    }

    const rows = await prisma.jarCode.findMany({
      where: { batchNo: batch, status: 'unused' },
      orderBy: { createdAt: 'asc' },
      select: { code: true },
      take: n,
    });
    const codes = filterValidJarCodes(rows.map((r) => r.code));

    if (codes.length === 0) {
      return { ok: false, error: '批次內無有效 8 位數字序號' };
    }

    revalidateJar();
    return { ok: true, count: codes.length, batchNo: batch, codes };
  } catch (e) {
    console.error('generateJarCodesBatch', e);
    return {
      ok: false,
      error: e instanceof Error ? e.message : '生成序號失敗',
    };
  }
}

export async function createManualJarCode(formData: FormData) {
  const code = normalizeJarCode(String(formData.get('code') ?? ''));
  const batchNo = String(formData.get('batchNo') ?? '').trim() || null;
  const productSku = String(formData.get('productSku') ?? '').trim() || null;
  const pointValue = parseInt(String(formData.get('pointValue') ?? '1'), 10) || 1;

  if (!isValidJarCodeFormat(code)) {
    return { ok: false as const, error: '序號須為 8 位數字' };
  }

  const exists = await prisma.jarCode.findUnique({ where: { code } });
  if (exists) return { ok: false as const, error: '序號已存在' };

  await prisma.jarCode.create({
    data: { code, batchNo, productSku, pointValue, status: 'unused' },
  });
  revalidateJar();
  return { ok: true as const };
}

export async function importJarCodes(formData: FormData) {
  const raw = String(formData.get('codes') ?? '');
  const batchNo = String(formData.get('batchNo') ?? '').trim() || `IMPORT-${Date.now()}`;
  const lines = raw
    .split(/[\n,;]+/)
    .map((l) => normalizeJarCode(l))
    .filter(Boolean);

  if (!lines.length) return { ok: false as const, error: '請貼上序號' };

  let created = 0;
  let skipped = 0;
  for (const code of lines) {
    if (!isValidJarCodeFormat(code)) {
      skipped++;
      continue;
    }
    try {
      await prisma.jarCode.create({
        data: { code, batchNo, pointValue: 1, status: 'unused' },
      });
      created++;
    } catch {
      skipped++;
    }
  }

  revalidateJar();
  return { ok: true as const, created, skipped };
}

/**
 * 相容既有 action 名稱，改為永久作廢未發放序號，保留點數與號碼。
 */
export async function deleteJarCode(formData: FormData) {
  const actor = await getCurrentUser();
  if (!actor || actor.role !== 'admin') return { ok: false as const, error: '僅 HQ 管理員可作廢序號' };
  const reason = String(formData.get('reason') ?? '').trim();
  if (reason.length < 2 || reason.length > 500) return { ok: false as const, error: '請填寫作廢原因（2–500 字）' };
  const id = String(formData.get('id') ?? '').trim();
  if (!id) return { ok: false as const, error: '缺少序號 ID' };

  const code = await prisma.jarCode.findUnique({
    where: { id },
    select: { status: true, code: true, redeemedByCustomerId: true },
  });
  if (!code) return { ok: false as const, error: '找不到序號' };

  try {
    await prisma.$transaction(async (tx) => {
      await voidAvailableJarCode(tx, { id, actorId: actor.userId, reason });
    });
  } catch (e) {
    console.error('deleteJarCode', e);
    return { ok: false as const, error: e instanceof Error ? e.message : '刪除失敗' };
  }

  revalidateJar();
  return { ok: true as const };
}

export async function adminRedeemJarCode(customerId: string, code: string) {
  const result = await redeemJarCode(customerId, code);
  if (result.ok) revalidateJar();
  return result;
}

export async function manualPointsAdjustment(formData: FormData) {
  const actor = await getCurrentUser();
  if (!actor || !canAdjustMemberPoints(actor.role)) {
    console.warn('manualPointsAdjustment denied', {
      actorUserId: actor?.userId ?? null,
      role: actor?.role ?? null,
    });
    return { ok: false as const, error: '需要 HQ 管理員或客服人員權限' };
  }

  const parsed = parseManualPointsInput({
    customerId: String(formData.get('customerId') ?? ''),
    mode: String(formData.get('mode') ?? ''),
    amount: String(formData.get('amount') ?? ''),
    reason: String(formData.get('reason') ?? ''),
    detail: String(formData.get('detail') ?? ''),
    requestId: String(formData.get('requestId') ?? ''),
  });
  if (!parsed.ok) return parsed;

  const input = parsed.value;
  const expectedStoreKey = formData.get('expectedStoreKey');

  try {
    const result = await prisma.$transaction(async (tx) => {
      // 同一會員的人工調整依序執行，避免同時送出造成餘額覆蓋。
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Customer" WHERE "id" = ${input.customerId} FOR UPDATE
      `;
      if (locked.length === 0) throw new Error('找不到此會員');

      // requestId 作為防重送鍵；在會員鎖內檢查可阻止連點產生兩筆流水。
      const existing = await tx.memberPointsLedger.findFirst({
        where: {
          customerId: input.customerId,
          sourceType: 'manual_adjustment',
          sourceRefId: input.requestId,
        },
        select: { id: true, pointsChange: true },
      });
      if (existing) {
        const currentBalance = await getMemberStorePointsBalance(tx, input.customerId);
        return {
          entryId: existing.id,
          pointsChange: existing.pointsChange,
          balanceBefore: currentBalance,
          balanceAfter: currentBalance,
          duplicated: true,
        };
      }

      const binding = await resolveMemberPointsStore(tx, input.customerId);
      if (!binding) throw new Error('請先核對會員的合作店家，再調整點數。');
      if (expectedStoreKey !== null && expectedStoreKey !== binding.storeKey) {
        return { changedStore: true as const };
      }
      await ensureJarExchangeService(tx, input.customerId);
      const entry = await appendPointsLedger(tx, {
        customerId: input.customerId,
        storeKey: binding.storeKey,
        sourceType: 'manual_adjustment',
        sourceRefId: input.requestId,
        pointsChange: input.pointsChange,
        note: formatManualPointsNote(input),
        createdByUserId: actor.userId,
      });
      return {
        entryId: entry.id,
        pointsChange: entry.pointsChange,
        balanceBefore: entry.storeBalanceBefore,
        balanceAfter: entry.storeBalanceAfter,
        duplicated: false,
      };
    });
    if ('changedStore' in result) {
      return { ok: false as const, error: '會員綁定的店家已變更，請重新整理後再調整點數。' };
    }
    revalidateJar();
    revalidatePath(`/customers/${input.customerId}`);
    revalidatePath(`/customers/${input.customerId}/jar-ledger`);
    revalidatePath(`/customers/${input.customerId}/points/adjust`);
    return { ok: true as const, ...result };
  } catch (e) {
    console.error('manualPointsAdjustment', {
      actorUserId: actor.userId,
      customerId: input.customerId,
      requestId: input.requestId,
      error: e instanceof Error ? e.message : String(e),
    });
    return { ok: false as const, error: e instanceof Error ? e.message : '調整失敗' };
  }
}

export async function createRewardCatalogItem(formData: FormData) {
  const rewardName = String(formData.get('rewardName') ?? '').trim();
  const pointsRequired = parseInt(String(formData.get('pointsRequired') ?? ''), 10);
  const couponFaceValue = parseFloat(String(formData.get('couponFaceValue') ?? ''));
  const internalCost = parseFloat(String(formData.get('internalCost') ?? ''));
  const partnerMerchantId = String(formData.get('partnerMerchantId') ?? '').trim() || null;
  const description = String(formData.get('description') ?? '').trim() || null;

  if (!rewardName || !Number.isFinite(pointsRequired) || pointsRequired < 1) {
    return { ok: false as const, error: '請填寫獎勵名稱與所需點數' };
  }

  const last = await prisma.rewardCatalog.findFirst({
    orderBy: { rewardCode: 'desc' },
    select: { rewardCode: true },
  });
  const n = last ? parseInt(last.rewardCode.replace('JAR-RWD-', ''), 10) : 0;
  const rewardCode = `JAR-RWD-${String(n + 1).padStart(3, '0')}`;

  await prisma.rewardCatalog.create({
    data: {
      rewardCode,
      rewardName,
      rewardType: 'grooming_coupon',
      pointsRequired,
      couponFaceValue: Number.isFinite(couponFaceValue) ? couponFaceValue : 0,
      internalCost: Number.isFinite(internalCost) ? internalCost : 0,
      partnerMerchantId,
      description,
      activeStatus: 'active',
    },
  });
  revalidateJar();
  return { ok: true as const };
}

export async function updateRewardCatalogItem(id: string, formData: FormData) {
  const rewardName = String(formData.get('rewardName') ?? '').trim();
  const pointsRequired = parseInt(String(formData.get('pointsRequired') ?? ''), 10);
  const couponFaceValue = parseFloat(String(formData.get('couponFaceValue') ?? ''));
  const internalCost = parseFloat(String(formData.get('internalCost') ?? ''));
  const partnerMerchantId = String(formData.get('partnerMerchantId') ?? '').trim() || null;

  await prisma.rewardCatalog.update({
    where: { id },
    data: {
      rewardName,
      pointsRequired,
      couponFaceValue,
      internalCost,
      partnerMerchantId,
    },
  });
  revalidateJar();
  return { ok: true as const };
}

export async function setRewardActiveStatus(id: string, activeStatus: 'active' | 'inactive') {
  await prisma.rewardCatalog.update({ where: { id }, data: { activeStatus } });
  revalidateJar();
}

export async function adminRedeemReward(customerId: string, rewardId: string) {
  const result = await redeemRewardForCustomer(customerId, rewardId);
  if (result.ok) revalidateJar();
  return result;
}

export async function searchCustomersForJarMember(q: string) {
  const term = q.trim();
  if (term.length < 1) return [];

  const rows = await prisma.customer.findMany({
    where: {
      OR: [
        { name: { contains: term, mode: 'insensitive' } },
        { customerId: { contains: term, mode: 'insensitive' } },
        { phone: { contains: term, mode: 'insensitive' } },
      ],
    },
    orderBy: { name: 'asc' },
    take: 40,
    select: {
      id: true,
      name: true,
      customerId: true,
      phone: true,
      services: {
        where: { serviceType: 'jar_exchange', serviceStatus: 'active' },
        select: { id: true },
      },
    },
  });

  return rows.map((c) => ({
    id: c.id,
    name: c.name,
    customerId: c.customerId,
    phone: c.phone,
    isJarMember: c.services.length > 0,
  }));
}

export async function enableJarExchangeForCustomer(customerId: string) {
  try {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, name: true },
    });
    if (!customer) {
      return { ok: false as const, error: '找不到客戶' };
    }

    const existing = await prisma.customerService.findUnique({
      where: { customerId_serviceType: { customerId, serviceType: 'jar_exchange' } },
      select: { serviceStatus: true },
    });
    if (existing?.serviceStatus === 'active') {
      return {
        ok: true as const,
        alreadyMember: true,
        customerId: customer.id,
        name: customer.name,
      };
    }

    await prisma.$transaction(async (tx) => {
      await syncCustomerServices(tx, customerId);
      await ensureJarExchangeService(tx, customerId);
    });
    revalidateJar();
    revalidatePath('/customers');
    return {
      ok: true as const,
      alreadyMember: false,
      customerId: customer.id,
      name: customer.name,
    };
  } catch (e) {
    console.error('enableJarExchangeForCustomer', e);
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : '加入失敗，請稍後再試',
    };
  }
}

export async function addJarExchangeMember(customerId: string) {
  const id = customerId?.trim();
  if (!id) return { ok: false as const, error: '請選擇客戶' };
  return enableJarExchangeForCustomer(id);
}

export async function createJarExchangeMember(input: CustomerCreateInput) {
  try {
    const created = await createCustomerRecord(input);
    const enabled = await enableJarExchangeForCustomer(created.id);
    if (!enabled.ok) {
      return { ok: false as const, error: enabled.error };
    }
    revalidatePath('/customers');
    return {
      ok: true as const,
      id: created.id,
      customerId: created.customerId,
      name: created.name,
    };
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : '建立失敗',
    };
  }
}

export async function createJarExchangeMemberFromForm(formData: FormData) {
  const pet = parsePetFieldsFromFormData(formData);
  return createJarExchangeMember({
    name: String(formData.get('name') ?? ''),
    type: String(formData.get('type') ?? 'individual') === 'business' ? 'business' : 'individual',
    phone: String(formData.get('phone') ?? ''),
    email: String(formData.get('email') ?? ''),
    address: String(formData.get('address') ?? ''),
    lineDisplay: String(formData.get('lineDisplay') ?? ''),
    ...pet,
  });
}

export async function syncCustomerServicesAction(customerId: string) {
  await syncCustomerServices(prisma, customerId);
  revalidatePath(`/customers/${customerId}`);
}

export type JarLineCampaignResult =
  | {
      ok: true;
      sent: number;
      skipped: number;
      failed: number;
      sentNames: string[];
      skippedNames: string[];
      failedNames: string[];
    }
  | { ok: false; error: string };

export type JarLineCampaignInput = {
  campaignName: string;
  selectedCustomerIds: string[];
  audienceConditions: string;
  exclusionConditions: string;
  message: string;
  preventDuplicates: boolean;
};

export async function sendJarLineCampaign(
  input: JarLineCampaignInput,
): Promise<JarLineCampaignResult> {
  try {
    const campaignName = input.campaignName.trim();
    const message = input.message.trim();
    const audienceConditions = input.audienceConditions.trim();
    const exclusionConditions = input.exclusionConditions.trim();
    const uniqueCustomerIds = [
      ...new Set(input.selectedCustomerIds.map((id) => id.trim()).filter(Boolean)),
    ];
    if (campaignName.length < 2 || campaignName.length > 80) {
      return { ok: false, error: '活動名稱需為 2–80 個字' };
    }
    if (!message || message.length > 2000) {
      return { ok: false, error: '訊息內容需為 1–2,000 個字' };
    }
    if (uniqueCustomerIds.length < 1 || uniqueCustomerIds.length > 200) {
      return { ok: false, error: '每次請選擇 1–200 位會員' };
    }

    const campaignKey = createHash('sha256')
      .update(campaignName.toLocaleLowerCase('zh-TW'))
      .digest('hex')
      .slice(0, 16);

    const members = await prisma.customer.findMany({
      where: {
        id: { in: uniqueCustomerIds },
        services: {
          some: { serviceType: 'jar_exchange' },
        },
      },
      select: {
        id: true,
        customerId: true,
        name: true,
        tags: true,
        lineUserId: true,
      },
    });

    let sent = 0;
    let skipped = 0;
    let failed = 0;
    const sentNames: string[] = [];
    const skippedNames: string[] = [];
    const failedNames: string[] = [];
    const outcomes: Array<{ customerId: string; name: string; status: string; reason?: string }> = [];

    for (const m of members) {
      const lineUserId = m.lineUserId;
      if (!lineUserId || isTestJarMember(m)) {
        skipped += 1;
        skippedNames.push(m.name);
        outcomes.push({
          customerId: m.id,
          name: m.name,
          status: 'skipped',
          reason: !lineUserId ? '未綁定 LINE' : '測試會員',
        });
        continue;
      }

      const already = input.preventDuplicates
        ? await prisma.statusAuditLog.findFirst({
            where: {
              entityType: JAR_LINE_CAMPAIGN_RECIPIENT_ENTITY,
              entityId: m.id,
              newStatus: 'sent',
              metadataJson: { contains: `\"campaignKey\":\"${campaignKey}\"` },
            },
            select: { id: true },
          })
        : null;
      if (already) {
        skipped += 1;
        skippedNames.push(m.name);
        outcomes.push({ customerId: m.id, name: m.name, status: 'skipped', reason: '避免重複發送' });
        continue;
      }

      const res = await pushLineText(lineUserId, message);
      if (!res.ok) {
        failed += 1;
        failedNames.push(m.name);
        outcomes.push({ customerId: m.id, name: m.name, status: 'failed', reason: res.error });
        continue;
      }

      await prisma.statusAuditLog.create({
        data: {
          entityType: JAR_LINE_CAMPAIGN_RECIPIENT_ENTITY,
          entityId: m.id,
          newStatus: 'sent',
          actorType: 'supervisor',
          metadataJson: JSON.stringify({ campaignKey, campaignName }),
        },
      });
      sent += 1;
      sentNames.push(m.name);
      outcomes.push({ customerId: m.id, name: m.name, status: 'sent' });
    }

    skipped += uniqueCustomerIds.length - members.length;
    await prisma.statusAuditLog.create({
      data: {
        entityType: JAR_LINE_CAMPAIGN_RUN_ENTITY,
        entityId: campaignKey,
        newStatus: failed > 0 ? 'completed_with_errors' : 'completed',
        actorType: 'supervisor',
        metadataJson: JSON.stringify({
          campaignKey,
          campaignName,
          audienceConditions,
          exclusionConditions,
          message,
          preventDuplicates: input.preventDuplicates,
          selectedCount: uniqueCustomerIds.length,
          sent,
          skipped,
          failed,
          outcomes,
        }),
      },
    });

    revalidatePath('/jar-exchange/members');
    return { ok: true, sent, skipped, failed, sentNames, skippedNames, failedNames };
  } catch (e) {
    console.error('sendJarLineCampaign', e);
    return {
      ok: false,
      error: e instanceof Error ? e.message : '發送失敗，請稍後再試',
    };
  }
}
