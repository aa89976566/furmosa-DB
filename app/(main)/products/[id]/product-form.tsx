'use client';

import { useFormStatus } from 'react-dom';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Save, Trash2 } from 'lucide-react';
import { useState, useTransition } from 'react';
import { PRODUCT_UNIT_OPTIONS } from '@/lib/product-units';
import { productCategoryLabel } from '@/lib/labels';
import { editPurchaseSource } from '@/lib/products/purchase-source';
import { cn } from '@/lib/utils';
import { PurchaseFields } from '@/components/products/purchase-fields';
import { applySupplySettings } from '@/lib/inventory/supply-settings';

type ProductInput = {
  inventorySourceProductId?: string | null;
  usesInventoryRecipe?: boolean;
  version?: string;
  id?: string;
  productId?: string;
  sku?: string;
  name: string;
  category: string;
  style: string | null;
  unit: string;
  price: number;
  cost: number;
  reorderPoint: number;
  status: string;
  vendorId: string | null;
  notes: string | null;
  purchaseUrl?: string | null;
  defaultTemperature: string | null;
  productCategory: string;
  businessTier: string | null;
  defaultConsignmentCommissionMode: string | null;
  defaultConsignmentCommissionValue: number | null;
  defaultWholesaleUnitPrice: number | null;
  consignmentEnabled: boolean | null;
  wholesaleEnabled: boolean | null;
  jarExchangeEnabled: boolean | null;
  commercialTermsVersion: number | null;
};

type VendorOption = { id: string; name: string; vendorId: string };

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: 'active', label: '上架' },
  { value: 'draft', label: '草稿' },
  { value: 'inactive', label: '下架' },
];

export function ProductForm({
  product,
  vendors,
  inventorySources = [],
  saveAction,
  deleteAction,
  submitLabel,
  formId,
  layout = 'default',
  productType = 'simple',
  variationCount = 0,
  canEditUnit = false,
  enablePurchasing = false,
}: {
  product: ProductInput;
  vendors: VendorOption[];
  inventorySources?: { id: string; name: string; sku: string }[];
  saveAction: (formData: FormData) => void | Promise<void>;
  deleteAction?: (
    formData: FormData,
  ) => Promise<{ ok: true } | { ok: false; error: string }> | void | Promise<void>;
  submitLabel?: string;
  formId?: string;
  layout?: 'default' | 'studio';
  productType?: 'simple' | 'variable';
  variationCount?: number;
  /** Only true for a standard product with no tier, balance, or ledger entry. */
  canEditUnit?: boolean;
  enablePurchasing?: boolean;
}) {
  const isEdit = Boolean(product.id);
  const studio = layout === 'studio';
  const variable = productType === 'variable';
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, startDelete] = useTransition();
  const router = useRouter();

  const initialPurchaseUrl = product.purchaseUrl ?? '';

  async function handleSave(formData: FormData) {
    if (enablePurchasing && !isEdit) {
      try { applySupplySettings('', String(formData.get('notes') ?? ''), formData); }
      catch (error) {
        window.alert(error instanceof Error ? error.message : '請確認進貨設定');
        return;
      }
    }
    if (formId) {
      const entered = String(formData.get('purchaseUrl') ?? '').trim();
      try { editPurchaseSource(null, entered); }
      catch { window.alert('請輸入有效的 http 或 https 貨源連結。'); return; }
    }
    await saveAction(formData);
    router.refresh();
  }
  const [retailCategory, setRetailCategory] = useState(product.category);
  const [consignmentEnabled, setConsignmentEnabled] = useState(Boolean(product.consignmentEnabled));
  const [wholesaleEnabled, setWholesaleEnabled] = useState(Boolean(product.wholesaleEnabled));
  const [commissionMode, setCommissionMode] = useState<'percent' | 'amount'>(
    product.defaultConsignmentCommissionMode === 'amount' ? 'amount' : 'percent',
  );
  const commissionDisplayValue = product.defaultConsignmentCommissionValue == null
    ? ''
    : product.defaultConsignmentCommissionMode === 'percent'
      ? product.defaultConsignmentCommissionValue / 100
      : product.defaultConsignmentCommissionValue;
  const [commissionValue, setCommissionValue] = useState(String(commissionDisplayValue));
  const [commissionTouched, setCommissionTouched] = useState(false);
  const recommendedCommission = retailCategory === 'freeze_dried'
    ? 30
    : retailCategory === 'treats'
      ? 20
      : null;
  const wholesaleLocked = isEdit && variationCount === 0 && !wholesaleEnabled;

  function handleDelete() {
    if (!product.id || !deleteAction) return;
    if (
      !confirm(
        '確定要刪除此商品？\n\n刪除後無法復原，並會一併移除寄賣店庫存／分潤規則與內部庫存紀錄。\n若商品已用於正式訂單或出貨，系統會擋下並提示改為「下架」。',
      )
    ) {
      return;
    }
    setDeleteError(null);
    const fd = new FormData();
    fd.set('id', product.id);
    startDelete(async () => {
      const res = await deleteAction(fd);
      if (res && !res.ok) setDeleteError(res.error);
    });
  }

  return (
    <div className="space-y-4">
      <form id={formId} action={handleSave} className={studio ? 'space-y-6' : 'space-y-4'}>
        {formId && <label className="block space-y-2 text-sm font-medium">
          貨源連結
          <Input name="purchaseUrl" type="url" defaultValue={initialPurchaseUrl}
            placeholder="貼上 LINE 或供應商商品網址" maxLength={2048} />
        </label>}
        {product.usesInventoryRecipe ? (
          <p className="text-sm text-muted-foreground">此商品接單現做，出貨依規格配方扣原料。</p>
        ) : product.productCategory === 'JAR_EXCHANGE' ? <label className="block space-y-2 text-sm font-medium">庫存來源單品
          <select name="inventorySourceProductId" defaultValue={product.inventorySourceProductId ?? ''} className="w-full rounded-md border bg-background p-2">
            <option value="">尚未設定（不可出貨）</option>
            {inventorySources.map(source => <option key={source.id} value={source.id}>{source.name} · {source.sku}</option>)}
          </select>
          <p className="text-sm text-muted-foreground">每罐依規格克數扣來源單品，不另建立換罐庫存。</p>
        </label> : null}
        {product.version && <input type="hidden" name="productVersion" value={product.version} />}
        {product.id && <input type="hidden" name="id" value={product.id} />}
        <input type="hidden" name="productType" value={productType} />
        <input type="hidden" name="productCategory" value={product.productCategory} />
        {variable ? (
          <>
            <input type="hidden" name="price" value={product.price} />
            <input type="hidden" name="cost" value={product.cost} />
            {!canEditUnit ? <input type="hidden" name="unit" value={product.unit} /> : null}
          </>
        ) : null}

        <div className={studio ? 'grid gap-4 md:grid-cols-2' : 'space-y-4'}>
          {product.productId && (
            <Field label="商品編號" layout={layout}>
              <span className="font-mono text-sm text-muted-foreground">{product.productId}</span>
            </Field>
          )}
          {product.sku && (
            <Field label="SKU" layout={layout}>
              <span className="font-mono text-sm text-muted-foreground">{product.sku}</span>
            </Field>
          )}

          <Field
            label="商品名稱"
            required
            layout={layout}
            className={studio ? 'md:col-span-2' : undefined}
          >
            <Input name="name" defaultValue={product.name} required maxLength={120} />
          </Field>

          <Field label="商品類型" layout={layout}>
            <select
              name="category"
              value={retailCategory}
              onChange={(event) => {
                const nextCategory = event.target.value;
                setRetailCategory(nextCategory);
                if (!isEdit && !commissionTouched && commissionMode === 'percent') {
                  const nextRecommendation = nextCategory === 'freeze_dried'
                    ? 30
                    : nextCategory === 'treats'
                      ? 20
                      : null;
                  if (nextRecommendation != null) {
                    setCommissionValue(String(nextRecommendation));
                  }
                }
              }}
              className="block w-full rounded-md border bg-background px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              {Object.entries(productCategoryLabel).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="口味／主要原料" layout={layout}>
            <Input
              name="style"
              defaultValue={product.style ?? ''}
              maxLength={60}
              placeholder="例如：丁香魚、雞肉南瓜、牛肉"
            />
          </Field>

          <Field label="廠商" layout={layout}>
            <select
              name="vendorId"
              defaultValue={product.vendorId ?? ''}
              className="block w-full rounded-md border bg-background px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">— 未指定 —</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.vendorId})
                </option>
              ))}
            </select>
          </Field>

          {enablePurchasing && !isEdit && <details className="rounded-xl border p-4">
            <summary className="cursor-pointer text-sm font-semibold">進貨設定（選填）</summary>
            <div className="mt-4"><PurchaseFields newProduct /></div>
          </details>}

          <details className={cn('group/advanced rounded-xl border', studio && 'md:col-span-2')}>
            <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold">
              進階設定
              <span className="font-normal text-muted-foreground group-open/advanced:hidden">展開</span>
              <span className="hidden font-normal text-muted-foreground group-open/advanced:inline">收合</span>
            </summary>
            <div className="grid gap-4 border-t p-4 md:grid-cols-2">

          <Field label="商務等級" layout={layout}>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex min-h-11 items-center gap-2 rounded-md border bg-background px-3 text-sm">
                <input
                  type="radio"
                  name="businessTier"
                  value="standard"
                  defaultChecked={(product.businessTier ?? 'standard') === 'standard'}
                />
                一般
              </label>
              <label className="flex min-h-11 items-center gap-2 rounded-md border bg-background px-3 text-sm">
                <input
                  type="radio"
                  name="businessTier"
                  value="premium"
                  defaultChecked={product.businessTier === 'premium'}
                />
                Premium
              </label>
            </div>
          </Field>

          <Field label="預設出貨溫層" layout={layout}>
            <select
              name="defaultTemperature"
              defaultValue={product.defaultTemperature ?? ''}
              className="block w-full rounded-md border bg-background px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">尚未設定</option>
              <option value="ambient">常溫</option>
              <option value="chilled">冷藏</option>
              <option value="frozen">冷凍</option>
            </select>
          </Field>

          {!variable || canEditUnit ? (
            <>
              <Field label="計價單位" layout={layout}>
                <select
                  name="unit"
                  defaultValue={product.unit}
                  className="block w-full rounded-md border bg-background px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {PRODUCT_UNIT_OPTIONS.map((unit) => (
                    <option key={unit} value={unit}>
                      {unit}
                    </option>
                  ))}
                  {!PRODUCT_UNIT_OPTIONS.includes(product.unit as (typeof PRODUCT_UNIT_OPTIONS)[number]) ? (
                    <option value={product.unit}>{product.unit}</option>
                  ) : null}
                </select>
              </Field>

              {!variable ? <Field label="基礎售價" required layout={layout}>
                <Input
                  name="price"
                  type="number"
                  min={0}
                  step="0.01"
                  defaultValue={product.price}
                  required
                />
              </Field> : null}

              {!variable ? <Field label="成本" layout={layout}>
                <Input
                  name="cost"
                  type="number"
                  min={0}
                  step="0.01"
                  defaultValue={product.cost}
                />
              </Field> : null}
            </>
          ) : null}

          <Field label="補貨點" layout={layout}>
            <Input
              name="reorderPoint"
              type="number"
              min={0}
              step={1}
              defaultValue={product.reorderPoint}
            />
          </Field>

          <Field label="狀態" layout={layout}>
            <select
              name="status"
              defaultValue={product.status}
              className="block w-full rounded-md border bg-background px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>

          <details
            id="product-commercial"
            className={cn(
              'group/commercial scroll-mt-28 rounded-xl border target:border-foreground target:ring-4 target:ring-foreground/10',
              studio && 'md:col-span-2',
            )}
          >
            <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold">
              店家合作設定
              <span className="font-normal text-muted-foreground group-open/commercial:hidden">展開</span>
              <span className="hidden font-normal text-muted-foreground group-open/commercial:inline">收合</span>
            </summary>

            <div className="grid gap-4 border-t p-4 lg:grid-cols-2">
              <section className={cn(
                'space-y-4 rounded-xl border-2 p-4',
                consignmentEnabled ? 'border-foreground bg-card' : 'border-muted bg-muted/20',
              )}>
                <label className="flex min-h-11 items-center gap-3 text-sm font-semibold">
                  <input
                    type="checkbox"
                    name="consignmentEnabled"
                    checked={consignmentEnabled}
                    onChange={(event) => {
                      const enabled = event.target.checked;
                      setConsignmentEnabled(enabled);
                      if (enabled && commissionMode === 'percent' && !commissionValue && recommendedCommission) {
                        setCommissionValue(String(recommendedCommission));
                      }
                    }}
                  />
                  啟用寄賣
                </label>
                {consignmentEnabled ? (
                  <div className="space-y-4 border-t pt-4">
                    <Field label="店家分潤計算" layout="studio">
                      <select
                        name="defaultConsignmentCommissionMode"
                        value={commissionMode}
                        onChange={(event) => {
                          const nextMode = event.target.value as 'percent' | 'amount';
                          setCommissionMode(nextMode);
                          setCommissionValue('');
                        }}
                        className="block w-full rounded-md border bg-background px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
                      >
                        <option value="percent">售價百分比</option>
                        <option value="amount">每件固定金額</option>
                      </select>
                    </Field>
                    <Field
                      label={commissionMode === 'percent' ? '店家分潤（%）' : '店家每件分潤（元）'}
                      layout="studio"
                    >
                      <Input
                        name="defaultConsignmentCommissionDisplayValue"
                        type="number"
                        min={commissionMode === 'percent' ? 0.01 : 1}
                        max={commissionMode === 'percent' ? 100 : undefined}
                        step={commissionMode === 'percent' ? 0.01 : 1}
                        value={commissionValue}
                        onChange={(event) => {
                          setCommissionTouched(true);
                          setCommissionValue(event.target.value);
                        }}
                        required
                      />
                      {commissionMode === 'percent' && recommendedCommission ? (
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="text-muted-foreground">
                            {retailCategory === 'freeze_dried' ? '凍乾' : '肉乾／零食'}建議 {recommendedCommission}%
                          </span>
                          <button
                            type="button"
                            className="font-medium underline underline-offset-4"
                            onClick={() => {
                              setCommissionTouched(true);
                              setCommissionValue(String(recommendedCommission));
                            }}
                          >
                            套用建議
                          </button>
                        </div>
                      ) : null}
                    </Field>
                  </div>
                ) : null}
              </section>

              <section className={cn(
                'space-y-4 rounded-xl border-2 p-4',
                isEdit && wholesaleEnabled ? 'border-foreground bg-card' : 'border-muted bg-muted/20',
              )}>
                {isEdit ? (
                  <>
                    <label className="flex min-h-11 items-center gap-3 text-sm font-semibold">
                      <input
                        type="checkbox"
                        name={wholesaleLocked ? undefined : 'wholesaleEnabled'}
                        checked={wholesaleEnabled}
                        disabled={wholesaleLocked}
                        onChange={(event) => {
                          if (!wholesaleLocked) setWholesaleEnabled(event.target.checked);
                        }}
                      />
                      啟用買斷
                    </label>
                    {wholesaleLocked ? (
                      <p className="text-xs text-muted-foreground">請先新增至少一個規格</p>
                    ) : null}
                    {wholesaleEnabled && variationCount === 0 ? (
                      <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                        此商品已啟用買斷，但目前沒有規格。可在此關閉；關閉後需先新增規格才能再啟用。
                      </p>
                    ) : null}
                    {wholesaleEnabled && !variable ? (
                      <div className="border-t pt-4">
                        <Field label="預設買斷進貨價（元）" layout="studio">
                          <Input
                            name="defaultWholesaleUnitPrice"
                            type="number"
                            min={1}
                            step={1}
                            defaultValue={product.defaultWholesaleUnitPrice ?? ''}
                          />
                        </Field>
                      </div>
                    ) : null}
                    {wholesaleEnabled && variable && variationCount > 0 ? (
                      <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                        請在上方「商品規格」為每個重量／包裝分別設定買斷進貨價。
                      </p>
                    ) : null}
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold">買斷</p>
                    <p className="text-sm text-muted-foreground">
                      商品建立並新增規格後，才可開放買斷。
                    </p>
                  </>
                )}
              </section>
            </div>

            <div className="px-4 pb-4">
            {product.productCategory === 'JAR_EXCHANGE' ? (
              <label className="flex min-h-11 items-center gap-3 rounded-xl border px-4 text-sm font-semibold">
                <input
                  type="checkbox"
                  name="jarExchangeEnabled"
                  defaultChecked={Boolean(product.jarExchangeEnabled)}
                />
                啟用換罐計畫
              </label>
            ) : null}
            {product.commercialTermsVersion ? (
              <p className="text-xs text-muted-foreground">
                版本 v{product.commercialTermsVersion}
              </p>
            ) : null}
            </div>
          </details>

          <Field
            label="備註"
            layout={layout}
            className={studio ? 'md:col-span-2' : undefined}
          >
            <textarea
              name="notes"
              defaultValue={product.notes ?? ''}
              rows={3}
              maxLength={1000}
              className="block w-full rounded-md border bg-background px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
            </div>
          </details>
        </div>

        <div className="flex flex-col gap-1 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
          {isEdit && deleteAction ? (
            <div className="flex flex-col items-start gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={deleting}
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={handleDelete}
              >
                <Trash2 className="mr-1 h-4 w-4" />
                {deleting ? '刪除中…' : '刪除'}
              </Button>
              {deleteError ? (
                <span className="max-w-md text-[11px] text-destructive">{deleteError}</span>
              ) : null}
            </div>
          ) : (
            <span />
          )}
          {!formId && <SaveButton label={submitLabel ?? '儲存變更'} />}
        </div>
      </form>
    </div>
  );
}

function Field({
  label,
  required,
  children,
  layout = 'default',
  className,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
  layout?: 'default' | 'studio';
  className?: string;
}) {
  if (layout === 'studio') {
    return (
      <div className={cn('space-y-1.5', className)}>
        <label className="text-xs font-medium text-muted-foreground">
          {label}
          {required && <span className="ml-0.5 text-destructive">*</span>}
        </label>
        <div>{children}</div>
      </div>
    );
  }

  return (
    <div className={cn('grid gap-1.5 sm:grid-cols-[120px_1fr] sm:items-center sm:gap-4', className)}>
      <label className="text-xs text-muted-foreground sm:text-right">
        {label}
        {required && <span className="ml-0.5 text-destructive">*</span>}
      </label>
      <div>{children}</div>
    </div>
  );
}

function SaveButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending}>
      <Save className="mr-1 h-4 w-4" />
      {pending ? '儲存中…' : label}
    </Button>
  );
}
