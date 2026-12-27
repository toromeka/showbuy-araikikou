import Link from "next/link";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { DRAFT_STATUS_LABEL, draftLines } from "@/lib/scan-import/drafts";
import { scanReaderAvailable } from "@/lib/scan-import/extract";
import { ScanUploadForm } from "./ScanUploadForm";

const LIST_LIMIT = 200;
const TABS = [
  { key: "draft", label: "未登録" },
  { key: "registered", label: "登録済み" },
  { key: "discarded", label: "取り込まない" },
  { key: "all", label: "すべて" },
] as const;

const slash = (d: Date | null) => (d ? d.toISOString().slice(0, 10).replaceAll("-", "/") : "");
const yen = (v: Prisma.Decimal | null) => (v === null ? "" : Number(v).toLocaleString());

export default async function ScanImportPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status = "draft" } = await searchParams;
  const tab = TABS.some((t) => t.key === status) ? status : "draft";
  const where: Prisma.scan_purchase_draftsWhereInput = tab === "all" ? {} : { status: tab };

  const [drafts, counts] = await Promise.all([
    prisma.scan_purchase_drafts.findMany({
      where,
      orderBy: { id: tab === "draft" ? "asc" : "desc" },
      take: LIST_LIMIT,
    }),
    prisma.scan_purchase_drafts.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const countOf = (s: string) =>
    s === "all"
      ? counts.reduce((sum, c) => sum + c._count._all, 0)
      : (counts.find((c) => c.status === s)?._count._all ?? 0);

  const fileIds = [...new Set(drafts.map((d) => d.file_id))];
  const supplierCodes = [...new Set(drafts.map((d) => d.supplier_code).filter((c): c is string => !!c))];
  const voucherIds = drafts.map((d) => d.purchase_voucher_id).filter((v): v is bigint => v !== null);
  const [files, suppliers, vouchers] = await Promise.all([
    prisma.scan_import_files.findMany({ where: { id: { in: fileIds } }, select: { id: true, file_name: true } }),
    prisma.suppliers.findMany({ where: { code: { in: supplierCodes } }, select: { code: true, name1: true } }),
    prisma.purchase_vouchers.findMany({ where: { id: { in: voucherIds } }, select: { id: true, voucher_no: true } }),
  ]);
  const fileName = new Map(files.map((f) => [f.id, f.file_name]));
  const supplierName = new Map(suppliers.map((s) => [s.code, s.name1]));
  const voucherNo = new Map(vouchers.map((v) => [v.id, v.voucher_no]));
  const reader = scanReaderAvailable();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="mb-2 text-lg font-bold text-slate-800">スキャン仕入伝票の取り込み</h1>
        <ul className="list-disc space-y-1 pl-5 text-xs text-slate-500">
          <li>各社の仕入伝票をスキャンしたPDFを「PDFファイルを選択」で選ぶ（複数のファイルをまとめて選べます。ドラッグして入れることもできます）と、「読み取る」で1ファイルずつ順に、伝票1枚ごとに仕入先・日付・明細などを読み取ります。何社分かを1つのPDFにまとめても構いません。</li>
          <li>読み取った伝票には取込番号（S000001からの通し番号）が付きます。登録した仕入伝票にも取込番号と先方の伝票番号が残ります。</li>
          <li>読み取った内容はまだ仕入伝票ではありません。一覧の「確認する」から原本と見比べて直し、「この内容で仕入伝票を登録」で登録してください。</li>
          <li>商品マスタに無い品名は手打ちコード「1」で入ります。マスタの商品にしたい行は、確認画面で商品コードを入れ直してください。</li>
        </ul>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-6 py-3 text-sm">
        <span className="text-slate-600">
          伝票の種類（テンプレート）を登録しておくと、その会社の伝票は仕入先が自動で決まります。
        </span>
        <Link
          href="/scan-import/templates"
          className="rounded border border-slate-300 bg-white px-4 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
        >
          伝票の種類（テンプレート）
        </Link>
      </div>

      <ScanUploadForm readerMessage={reader.ok ? undefined : reader.message} />

      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <nav className="flex flex-wrap gap-2 text-sm">
            {TABS.map((t) => (
              <Link
                key={t.key}
                href={`/scan-import?status=${t.key}`}
                className={`rounded px-3 py-1 ${tab === t.key ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}
              >
                {t.label}（{countOf(t.key)}）
              </Link>
            ))}
          </nav>
          <a href={`/scan-import/export?status=${tab}`} className="text-sm text-blue-600 hover:underline">
            この一覧をCSVで出力
          </a>
        </div>

        {drafts.length === 0 ? (
          <p className="text-sm text-slate-500">該当する伝票はありません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm" data-testid="scan-draft-list">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="pb-2">取込番号</th>
                  <th className="pb-2">ファイル（ページ）</th>
                  <th className="pb-2">仕入先</th>
                  <th className="pb-2">伝票日付</th>
                  <th className="pb-2">先方伝票番号</th>
                  <th className="pb-2 text-right">合計（伝票）</th>
                  <th className="pb-2 text-right">明細</th>
                  <th className="pb-2">状態</th>
                  <th className="pb-2"></th>
                </tr>
              </thead>
              <tbody>
                {drafts.map((d) => (
                  <tr key={d.id.toString()} className="border-t border-slate-100">
                    <td className="py-2 font-mono">{d.import_no}</td>
                    <td className="py-2 text-xs text-slate-600">
                      {fileName.get(d.file_id)}
                      {d.page_from && `（${d.page_from}${d.page_to && d.page_to !== d.page_from ? `〜${d.page_to}` : ""}ページ）`}
                    </td>
                    <td className="py-2">
                      {d.status === "draft" && d.template_id === null && (
                        <span className="mr-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">新しい種類</span>
                      )}
                      {d.supplier_code ? (
                        <>
                          <span className="font-mono text-xs text-slate-500">{d.supplier_code}</span>{" "}
                          {supplierName.get(d.supplier_code)}
                        </>
                      ) : (
                        <span className="text-amber-700">
                          未確定{d.supplier_name_read && `（読み取り: ${d.supplier_name_read}）`}
                        </span>
                      )}
                    </td>
                    <td className="py-2">{slash(d.voucher_date)}</td>
                    <td className="py-2">{d.supplier_voucher_no}</td>
                    <td className="py-2 text-right">{yen(d.printed_total)}</td>
                    <td className="py-2 text-right">{draftLines(d.lines).length}行</td>
                    <td className="py-2">
                      {DRAFT_STATUS_LABEL[d.status] ?? d.status}
                      {d.purchase_voucher_id !== null && voucherNo.has(d.purchase_voucher_id) && (
                        <Link
                          href={`/purchase-vouchers/${d.purchase_voucher_id}`}
                          className="ml-1 text-xs text-blue-600 hover:underline"
                        >
                          {voucherNo.get(d.purchase_voucher_id)}
                        </Link>
                      )}
                    </td>
                    <td className="py-2 text-right">
                      <Link href={`/scan-import/${d.id}`} className="text-blue-600 hover:underline">
                        {d.status === "draft" ? "確認する" : "見る"}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {drafts.length === LIST_LIMIT && (
              <p className="mt-2 text-xs text-slate-500">表示は{LIST_LIMIT}件までです。</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
