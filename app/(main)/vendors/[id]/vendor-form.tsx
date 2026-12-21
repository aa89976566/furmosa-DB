'use client';

import { useRouter } from 'next/navigation';
import { useFormStatus } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Save, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { basisPointsToPercent } from '@/lib/vendor-consignment-settings';
import { googleSheetUrl, type VendorSheets } from '@/lib/inventory/vendor-sheets';

type VendorInput = {
  id?: string;
  version?: string;
  vendorId?: string;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  paymentTerms: string | null;
  notes: string | null;
  status: string;
  supplierConsignmentEnabled: boolean;
  furmosaShareBps: number | null;
};

export function VendorForm({
  vendor,
  sheets,
  editSheets = false,
  saveAction,
  deleteAction,
  submitLabel,
}: {
  vendor: VendorInput;
  sheets?: VendorSheets;
  editSheets?: boolean;
  saveAction: (formData: FormData) => void | Promise<void>;
  deleteAction?: (formData: FormData) => void | Promise<void>;
  submitLabel?: string;
}) {
  const router = useRouter();
  const deleteFormRef = useRef<HTMLFormElement>(null);
  const isEdit = Boolean(vendor.id);
  const [sheetError, setSheetError] = useState('');

  return (
    <div className="space-y-4">
      <form
        onSubmit={event => {
          if (!editSheets) return;
          const form = new FormData(event.currentTarget);
          try {
            googleSheetUrl(String(form.get('orderSheetUrl') ?? ''));
            googleSheetUrl(String(form.get('dispatchSheetUrl') ?? ''));
          } catch (error) {
            event.preventDefault();
            setSheetError(error instanceof Error ? error.message : '請確認試算表連結');
          }
        }}
        action={async (formData) => {
          try {
            await saveAction(formData);
            router.refresh();
          } catch (e) {
            alert(e instanceof Error ? e.message : '儲存失敗');
          }
        }}
        className="space-y-4"
      >
        {vendor.id && <input type="hidden" name="id" value={vendor.id} />}
        {vendor.version && <input type="hidden" name="vendorVersion" value={vendor.version} />}

        {vendor.vendorId && (
          <Field label="廠商編號">
            <span className="font-mono text-sm text-muted-foreground">{vendor.vendorId}</span>
          </Field>
        )}

        <Field label="名稱" required>
          <Input aria-label="名稱" name="name" defaultValue={vendor.name} required maxLength={120} />
        </Field>

        <Field label="聯絡人">
          <Input name="contactName" defaultValue={vendor.contactName ?? ''} maxLength={60} />
        </Field>

        <Field label="電話">
          <Input
            name="phone"
            type="tel"
            defaultValue={vendor.phone ?? ''}
            maxLength={40}
            placeholder="例：02-2345-6789"
          />
        </Field>

        <Field label="Email">
          <Input
            name="email"
            type="text"
            inputMode="email"
            defaultValue={vendor.email ?? ''}
            maxLength={120}
            placeholder="contact@example.com（選填）"
          />
        </Field>

        <Field label="地址">
          <Input name="address" defaultValue={vendor.address ?? ''} maxLength={200} />
        </Field>

        <Field label="付款條件">
          <Input
            name="paymentTerms"
            defaultValue={vendor.paymentTerms ?? ''}
            maxLength={120}
            placeholder="例：月結 30 天"
          />
        </Field>

        {(editSheets || sheets) && <section id="vendor-sheets" aria-label="廠商表單"
          className="min-w-0 space-y-3 rounded-lg border bg-muted/20 p-4 text-sm">
          <h3 className="font-semibold">廠商表單</h3>
          {editSheets && <p className="text-xs leading-relaxed text-muted-foreground">
            可貼同一份 Google 試算表的不同分頁。留空可移除連結。單次寄貨單請另存到對應批次。
          </p>}
          {(['order', 'dispatch'] as const).map(kind => {
            const title = kind === 'order' ? '訂貨表' : '寄貨明細表';
            const href = sheets?.[kind];
            if (!href && !editSheets) return null;
            return <div key={kind} className="space-y-1">
              {editSheets && <label className="block font-medium">{title}連結
                <Input name={kind + 'SheetUrl'} aria-label={title + '連結'} type="url" maxLength={2048}
                  className="mt-1 h-11 min-w-0 text-base font-normal" defaultValue={href ?? ''}
                  onChange={() => setSheetError('')} placeholder="https://docs.google.com/…" />
              </label>}
              {href && <a className="inline-block py-2 font-semibold underline underline-offset-2"
                href={href} target="_blank" rel="noopener noreferrer">開啟{title}</a>}
            </div>;
          })}
          {sheetError && <p role="alert" className="text-destructive">{sheetError}</p>}
          {vendor.id && vendor.status === 'active' && <Button asChild variant="outline" className="min-h-11">
            <a href={'/inventory/supply?tab=vendors&vendor=' + encodeURIComponent(vendor.id)}>合併叫貨</a>
          </Button>}
        </section>}

        <div className="rounded-lg border bg-muted/20 p-4">
          <label className="inline-flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              name="supplierConsignmentEnabled"
              value="1"
              defaultChecked={vendor.supplierConsignmentEnabled}
              className="h-4 w-4 rounded border"
            />
            啟用供應商寄賣對帳
          </label>
          <p className="mt-1 text-xs text-muted-foreground">
            只用於供應商應付帳款，與店家寄賣佣金分開計算。
          </p>
          <div className="mt-3 grid gap-1.5 sm:grid-cols-[120px_1fr] sm:items-center sm:gap-4">
            <label className="text-xs text-muted-foreground sm:text-right" htmlFor="furmosaSharePercent">
              匠寵分潤
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="furmosaSharePercent"
                name="furmosaSharePercent"
                type="number"
                inputMode="decimal"
                min="0"
                max="100"
                step="0.01"
                defaultValue={basisPointsToPercent(vendor.furmosaShareBps)}
                placeholder="例：25"
                className="max-w-40"
              />
              <span className="text-sm text-muted-foreground">%</span>
            </div>
          </div>
          <p className="mt-2 text-xs text-muted-foreground sm:pl-[136px]">
            例如輸入 25，代表匠寵保留 25%，供應商應付 75%。幣別固定為 TWD。
          </p>
        </div>

        <Field label="備註">
          <textarea
            name="notes"
            aria-label="備註"
            defaultValue={vendor.notes ?? ''}
            rows={3}
            maxLength={1000}
            className="block w-full rounded-md border bg-background px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </Field>

        <Field label="狀態">
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="statusActive"
              value="1"
              defaultChecked={vendor.status === 'active'}
              className="h-4 w-4 rounded border"
            />
            啟用中
          </label>
        </Field>

        <div className="flex items-center justify-between gap-2 border-t pt-4">
          {isEdit && deleteAction ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={async () => {
                if (
                  !confirm('確定要刪除此廠商？刪除後無法復原（若仍綁定商品將無法刪除）。')
                ) {
                  return;
                }
                const fd = new FormData();
                fd.set('id', vendor.id!);
                try {
                  await deleteAction(fd);
                } catch (e) {
                  alert(e instanceof Error ? e.message : '刪除失敗');
                }
              }}
            >
              <Trash2 className="mr-1 h-4 w-4" />
              刪除
            </Button>
          ) : (
            <span />
          )}
          <SaveButton label={submitLabel ?? '儲存變更'} />
        </div>
      </form>
    </div>
  );
}

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-1.5 sm:grid-cols-[120px_1fr] sm:items-center sm:gap-4">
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
