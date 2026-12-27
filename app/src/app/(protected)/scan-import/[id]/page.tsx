import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { HANDWRITE_PRODUCT_CODE } from "@/lib/product-codes";
import { DRAFT_STATUS_LABEL, draftLines, findSameSupplierVoucherNo } from "@/lib/scan-import/drafts";
import { scannedLineToCost } from "@/lib/scan-import/types";
import { PurchaseVoucherForm } from "../../purchase-vouchers/PurchaseVoucherForm";
import { DraftStatusButton } from "./DraftStatusButton";

const num = (v: { toString(): string } | null) => (v === null ? null : Number(v.toString()));
const fmt = (v: number | null) => (v === null ? "" : v.toLocaleString());

export default async function ScanDraftPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ templateApplied?: string }>;
}) {
  const { id } = await params;
  const { templateApplied } = await searchParams;
  if (!/^\d+$/.test(id)) notFound();
  const draft = await prisma.scan_purchase_drafts.findUnique({ where: { id: BigInt(id) } });
  if (!draft) notFound();

  const [file, suppliers, staffOptions, taxRateRows, sameNoDrafts, sameNoVouchers, nextDraft, voucher, template] = await Promise.all([
    prisma.scan_import_files.findUnique({ where: { id: draft.file_id }, select: { id: true, file_name: true } }),
    prisma.suppliers.findMany({
      where: { is_active: true },
      orderBy: { code: "asc" },
      select: { code: true, name1: true, staff_code: true, rounding_method: true },
    }),
    prisma.staff.findMany({ where: { is_active: true }, orderBy: { code: "asc" } }),
    prisma.tax_rate_history.findMany({ orderBy: { starts_on: "asc" } }),
    findSameSupplierVoucherNo(draft),
    draft.supplier_code && draft.supplier_voucher_no
      ? prisma.purchase_vouchers.findMany({
          where: {
            supplier_code: draft.supplier_code,
            supplier_voucher_no: draft.supplier_voucher_no,
            ...(draft.purchase_voucher_id !== null ? { id: { not: draft.purchase_voucher_id } } : {}),
          },
          select: { id: true, voucher_no: true },
        })
      : Promise.resolve([]),
    prisma.scan_purchase_drafts.findFirst({
      where: { status: "draft", id: { not: draft.id } },
      orderBy: [{ id: "asc" }],
      select: { id: true },
    }),
    draft.purchase_voucher_id !== null
      ? prisma.purchase_vouchers.findUnique({
          where: { id: draft.purchase_voucher_id },
          select: { id: true, voucher_no: true },
        })
      : Promise.resolve(null),
    draft.template_id !== null
      ? prisma.scan_voucher_templates.findUnique({ where: { id: draft.template_id }, select: { id: true, name: true } })
      : Promise.resolve(null),
  ]);

  const lines = draftLines(draft.lines);
  const taxRates = taxRateRows.map((t) => ({ starts_on: t.starts_on.toISOString().slice(0, 10), rate: t.rate.toString() }));
  const pdfUrl = `/scan-import/files/${draft.file_id}/pdf${draft.page_from ? `#page=${draft.page_from}` : ""}`;
  const matchedSupplier = draft.supplier_code ? suppliers.find((s) => s.code === draft.supplier_code) : null;

  const defaults = {
    supplier_code: draft.supplier_code ?? "",
    voucher_date: draft.voucher_date?.toISOString().slice(0, 10) ?? new Date().toISOString().slice(0, 10),
    staff_code: matchedSupplier?.staff_code ?? null,
    remarks: null,
    lines: lines.map((l, i) => {
      const { quantity, cost_price } = scannedLineToCost(l);
      return {
        key: `scan-${i}`,
        product_code: HANDWRITE_PRODUCT_CODE,
        product_name: l.product_name,
        spec: l.spec ?? "",
        unit: l.unit ?? "",
        category: "",
        quantity: String(quantity),
        cost_price: cost_price === null ? "" : String(cost_price),
        note: l.note ?? "",
      };
    }),
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-bold text-slate-800">
          スキャン仕入伝票の確認 <span className="font-mono">{draft.import_no}</span>
          <span className="ml-3 rounded bg-slate-100 px-2 py-0.5 text-xs font-normal text-slate-600" data-testid="draft-status">
            {DRAFT_STATUS_LABEL[draft.status] ?? draft.status}
          </span>
        </h1>
        <div className="flex items-center gap-4 text-sm">
          {draft.status !== "registered" && <DraftStatusButton id={id} discarded={draft.status === "discarded"} />}
          <Link href="/scan-import" className="text-blue-600 hover:underline">
            一覧へ戻る
          </Link>
        </div>
      </div>

      {draft.status === "registered" && (
        <div className="rounded border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
          {voucher ? (
            <>
              仕入伝票{" "}
              <Link href={`/purchase-vouchers/${voucher.id}`} className="font-semibold text-blue-600 hover:underline">
                {voucher.voucher_no}
              </Link>{" "}
              として登録しました。
            </>
          ) : (
            <>登録した仕入伝票は削除されています。</>
          )}
          {nextDraft && (
            <Link href={`/scan-import/${nextDraft.id}`} className="ml-4 text-blue-600 hover:underline">
              次の未登録の伝票へ
            </Link>
          )}
        </div>
      )}

      {templateApplied !== undefined && (
        <p className="rounded bg-green-50 px-4 py-3 text-sm text-green-800">
          伝票の種類を登録しました。
          {Number(templateApplied) > 1 && `同じ会社の未登録の伝票${Number(templateApplied) - 1}枚にも当てはめました。`}
        </p>
      )}

      {draft.status === "draft" && !template && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          data-testid="new-template-notice"
        >
          <span>
            新しい種類の伝票です。登録してください。登録すると、次からこの会社の伝票は仕入先が自動で決まります。
          </span>
          <Link
            href={`/scan-import/templates/new?draft=${id}`}
            className="rounded bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
          >
            この伝票の種類を登録
          </Link>
        </div>
      )}

      <section className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
        <dl className="grid grid-cols-[8rem_1fr] gap-y-1">
          <dt className="text-slate-500">ファイル</dt>
          <dd>
            {file?.file_name}
            {draft.page_from && `（${draft.page_from}${draft.page_to && draft.page_to !== draft.page_from ? `〜${draft.page_to}` : ""}ページ）`}
          </dd>
          <dt className="text-slate-500">伝票の種類</dt>
          <dd>
            {template ? (
              <Link href={`/scan-import/templates/${template.id}`} className="text-blue-600 hover:underline">
                {template.name}
              </Link>
            ) : (
              <span className="text-slate-500">未登録</span>
            )}
          </dd>
          <dt className="text-slate-500">読み取った仕入先</dt>
          <dd>
            {draft.supplier_name_read ?? "（読み取れませんでした）"}
            {draft.supplier_phone_read && <span className="ml-2 text-xs text-slate-500">{draft.supplier_phone_read}</span>}
            {!draft.supplier_code && draft.status === "draft" && (
              <span className="ml-2 text-xs font-semibold text-amber-700">仕入先マスタの1社に決められませんでした。仕入先を選んでください。</span>
            )}
          </dd>
        </dl>
        {draft.reading_notes && (
          <p className="mt-2 rounded bg-amber-50 px-3 py-2 text-xs text-amber-900">読み取りの注意: {draft.reading_notes}</p>
        )}
        {(sameNoVouchers.length > 0 || sameNoDrafts.length > 0) && (
          <div className="mt-2 rounded bg-red-50 px-3 py-2 text-xs text-red-800" data-testid="duplicate-warning">
            同じ仕入先・同じ先方伝票番号（{draft.supplier_voucher_no}）の伝票がほかにあります。二重に取り込んでいないか確認してください:
            {sameNoVouchers.map((v) => (
              <Link key={`v${v.id}`} href={`/purchase-vouchers/${v.id}`} className="ml-2 text-blue-600 hover:underline">
                仕入伝票 {v.voucher_no}
              </Link>
            ))}
            {sameNoDrafts.map((d) => (
              <Link key={`d${d.id}`} href={`/scan-import/${d.id}`} className="ml-2 text-blue-600 hover:underline">
                取り込み（{DRAFT_STATUS_LABEL[d.status] ?? d.status}）
              </Link>
            ))}
          </div>
        )}
      </section>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="xl:sticky xl:top-4 xl:self-start">
          <iframe
            src={pdfUrl}
            title="スキャンした伝票の原本"
            className="h-[60vh] w-full rounded border border-slate-200 bg-white xl:h-[85vh]"
          />
          <a href={pdfUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs text-blue-600 hover:underline">
            原本を別のタブで開く
          </a>
        </div>
        <div>
          {draft.status === "draft" ? (
            <PurchaseVoucherForm
              mode="create"
              suppliers={suppliers}
              staffOptions={staffOptions}
              taxRates={taxRates}
              defaults={defaults}
              scanDraft={{
                id,
                importNo: draft.import_no,
                supplierVoucherNo: draft.supplier_voucher_no,
                printed: {
                  subtotal: num(draft.printed_subtotal),
                  tax: num(draft.printed_tax),
                  total: num(draft.printed_total),
                },
              }}
            />
          ) : (
            <ReadOnlyLines lines={defaults.lines} total={num(draft.printed_total)} />
          )}
        </div>
      </div>
    </div>
  );
}

function ReadOnlyLines({
  lines,
  total,
}: {
  lines: { key: string; product_name: string; spec: string; quantity: string; unit: string; cost_price: string }[];
  total: number | null;
}) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-3 text-sm font-bold text-slate-600">読み取った明細</h2>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            <th className="pb-2">品名</th>
            <th className="pb-2">規格</th>
            <th className="pb-2 text-right">数量</th>
            <th className="pb-2">単位</th>
            <th className="pb-2 text-right">単価</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key} className="border-t border-slate-100">
              <td className="py-1.5">{l.product_name}</td>
              <td className="py-1.5">{l.spec}</td>
              <td className="py-1.5 text-right">{l.quantity}</td>
              <td className="py-1.5">{l.unit}</td>
              <td className="py-1.5 text-right">{l.cost_price}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {total !== null && <p className="mt-3 text-right text-sm text-slate-600">伝票の合計: {fmt(total)}</p>}
    </section>
  );
}
