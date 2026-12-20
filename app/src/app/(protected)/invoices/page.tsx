import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { PrintButtons } from "@/components/PrintButtons";
import { closingDayLabel, todayInJapan } from "@/lib/closing-date";
import { defaultClosingDay, lookupInvoice, type InvoiceRecordRow } from "@/lib/invoice-lookup";
import { InvoiceForm, type InvoiceCustomerOption } from "./InvoiceForm";

const slash = (d: string) => d.replaceAll("-", "/");
const yen = (n: number) => Math.round(n).toLocaleString();
// 前回の請求更新が無いとき（取引の始めから）は「〜 締め日」
const periodLabel = (from: string | null, to: string) => `${from ? `${slash(from)} ` : ""}〜 ${slash(to)}`;

// 請求書発行。得意先を選ぶと締日（締日グループ）を確認し、当月分または選んだ月の請求書を出して印刷できる。
// 請求更新済みの月は確定した請求書、まだ請求更新していない月は締め日までの内容で計算した仮の請求書になる。
export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const today = todayInJapan();
  const thisMonth = `${today.y}-${String(today.m).padStart(2, "0")}`;
  const customerCode = typeof sp.customer === "string" ? sp.customer.trim() : "";
  const month = typeof sp.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : thisMonth;
  const [year, mon] = month.split("-").map(Number);

  const [customerRows, defaultDay] = await Promise.all([
    prisma.customers.findMany({
      where: { is_active: true },
      select: { code: true, name1: true, kana: true, closing_day: true, billing_customer_code: true },
      orderBy: { code: "asc" },
    }),
    defaultClosingDay(),
  ]);
  // 子の得意先は、請求先（親）の締日で請求する
  const byCode = new Map(customerRows.map((c) => [c.code, c]));
  const customers: InvoiceCustomerOption[] = customerRows.map((c) => {
    const root = (c.billing_customer_code && byCode.get(c.billing_customer_code)) || c;
    return {
      code: c.code,
      name: c.name1,
      kana: c.kana ?? "",
      closingLabel: closingDayLabel(root.closing_day ?? defaultDay),
      billTo: root.code !== c.code ? `${root.code} ${root.name1}` : null,
    };
  });

  const result = customerCode ? await lookupInvoice(customerCode, year, mon) : null;
  const todayStr = `${thisMonth}-${String(today.d).padStart(2, "0")}`;

  return (
    <div className="max-w-5xl space-y-6">
      <div>
        <h1 className="mb-1 text-lg font-bold text-slate-800">請求書発行</h1>
        <p className="text-sm text-slate-600">
          得意先を選ぶと締日を確認して、当月分（または選んだ月）の請求書を表示します。請求更新済みの月は確定した請求書、まだ請求更新していない月は締め日までの内容で計算した仮の請求書になります。
        </p>
        <p className="mt-1 text-xs text-amber-700">
          ※ 請求書のレイアウトはまだ仮のものです（正式なレイアウトは、今お使いの請求書の用紙に合わせて作ります）。
        </p>
      </div>

      <InvoiceForm key={`${customerCode}|${month}`} customers={customers} customerCode={customerCode} month={month} thisMonth={thisMonth} />

      {result && "error" in result && (
        <p className="rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{result.error}</p>
      )}

      {result && !("error" in result) && (
        <>
          <section className="rounded-lg border border-slate-200 bg-white p-6" aria-label="請求書">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-bold text-slate-800">
                {result.root.code} {result.root.name} 様　{year}年{mon}月分
              </h2>
              <p className="text-sm text-slate-600">
                締日: <span className="font-semibold text-slate-800">{result.closingDayLabel}</span>
                （締め日 {slash(result.closingDate)}）
              </p>
            </div>
            {result.customer.code !== result.root.code && (
              <p className="mb-4 rounded bg-slate-50 px-3 py-2 text-sm text-slate-600">
                {result.customer.code} {result.customer.name} は「{result.root.code} {result.root.name}」へまとめて請求しているため、請求先の請求書を表示しています。
              </p>
            )}

            {result.status === "confirmed" && (
              <>
                <StatusBadge kind="confirmed" />
                <AmountTable rows={result.records} />
              </>
            )}

            {result.status === "covered" && (
              <>
                <StatusBadge kind="confirmed" />
                <p className="mb-3 text-sm text-slate-600">
                  この月の締め日（{slash(result.closingDate)}）は、次の請求書に含まれています。
                </p>
                {result.records.length > 0 ? (
                  <AmountTable rows={result.records} />
                ) : (
                  <p className="text-sm text-slate-500">該当する請求書が見つかりません。</p>
                )}
              </>
            )}

            {result.status === "draft" && result.draft && (
              <>
                <StatusBadge kind="draft" />
                <p className="mb-3 text-sm text-slate-600">
                  まだ請求更新をしていないため、締め日（{slash(result.closingDate)}）までの内容で計算した仮の請求書です。請求更新を実行すると確定します。
                  {result.closingDate > todayStr && " 締め日前のため、締め日までに売上・入金が増えると金額が変わります。"}
                </p>
                <AmountTable
                  rows={[
                    {
                      id: result.draft.targetId,
                      periodFrom: result.draft.periodFrom,
                      periodTo: result.closingDate,
                      previousBalance: result.draft.previous_balance,
                      salesAmount: result.draft.sales_amount,
                      taxAmount: result.draft.tax_amount,
                      receiptAmount: result.draft.receipt_amount,
                      billedAmount: result.draft.billed_amount,
                    },
                  ]}
                />
                <p className="mt-2 text-xs text-slate-500">
                  対象の売上伝票: {result.draft.voucher_count.toLocaleString()}件
                  {result.draft.voucher_count === 0 && result.draft.billed_amount === 0 && "（この期間に請求する内容はありません）"}
                </p>
              </>
            )}
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="mb-3 text-sm font-bold text-slate-600">最近の請求書（請求更新済み）</h2>
            {result.history.length === 0 ? (
              <p className="text-sm text-slate-500">まだ請求更新した請求書はありません。</p>
            ) : (
              <AmountTable rows={result.history} showMonthLink={{ customer: result.customer.code }} />
            )}
          </section>
        </>
      )}
    </div>
  );
}

function StatusBadge({ kind }: { kind: "confirmed" | "draft" }) {
  return kind === "confirmed" ? (
    <span className="mb-3 inline-block rounded bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-800">請求更新済み（確定）</span>
  ) : (
    <span className="mb-3 inline-block rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">請求更新前（仮の請求書）</span>
  );
}

function AmountTable({ rows, showMonthLink }: { rows: InvoiceRecordRow[]; showMonthLink?: { customer: string } }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] text-sm">
        <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
          <tr>
            <th className="pb-2">締め日</th>
            <th className="pb-2">対象期間</th>
            <th className="pb-2 text-right">前回請求残</th>
            <th className="pb-2 text-right">売上金額</th>
            <th className="pb-2 text-right">消費税額</th>
            <th className="pb-2 text-right">入金額</th>
            <th className="pb-2 text-right">今回請求額</th>
            <th className="pb-2"></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-slate-50">
              <td className="py-2">
                {showMonthLink ? (
                  <Link
                    href={`/invoices?customer=${encodeURIComponent(showMonthLink.customer)}&month=${r.periodTo.slice(0, 7)}`}
                    className="text-blue-600 hover:underline"
                  >
                    {slash(r.periodTo)}
                  </Link>
                ) : (
                  slash(r.periodTo)
                )}
              </td>
              <td className="py-2 text-slate-500">{periodLabel(r.periodFrom, r.periodTo)}</td>
              <td className="py-2 text-right">{yen(r.previousBalance)}</td>
              <td className="py-2 text-right">{yen(r.salesAmount)}</td>
              <td className="py-2 text-right">{yen(r.taxAmount)}</td>
              <td className="py-2 text-right">{yen(r.receiptAmount)}</td>
              <td className="py-2 text-right font-semibold">{yen(r.billedAmount)}</td>
              <td className="py-2 text-right">
                <PrintButtons docType="invoice" targetId={r.id} previewHref={`/invoices/print?target=${encodeURIComponent(r.id)}`} compact />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
