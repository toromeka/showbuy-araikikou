import { prisma } from "@/lib/prisma";
import type { PrintedPdf } from "@/lib/pdf";
import { bankInfoHtml, companyInfoHtml, dateStr, escapeHtml, htmlToPdfBuffer, pdfPage, todayStr, yen } from "@/lib/pdf";
import { toDateOnly } from "@/lib/billing-calc";
import { draftInvoiceAmounts, parseInvoiceTarget } from "@/lib/invoice-lookup";

// 「請求書」PDF。レイアウトはまだ仮のもの（正式なレイアウトは、今お使いの請求書の用紙に合わせて作り直す予定）。
// targetId は src/lib/invoice-lookup.ts の InvoiceTarget の形式:
// - 請求実績の番号: 請求更新済みの請求書。明細は、この請求グループ（得意先＋請求先をまとめた子会社群）に属し、
//   かつこの実績の対象期間（period_from〜period_to）に入る売上伝票を再集計して表示する。これは請求更新の取り消し処理
//   （reverseBillingClosing）が対象伝票を再特定するのに使っているのと同じ絞り込み条件で、
//   中間テーブルを持たずに「この請求に何が含まれていたか」を後から正確に再現できる。
// - 得意先コード@締め日: 請求更新前の仮の請求書。請求更新と同じ計算で、締め日までの内容を出す。
// closingId を指定した場合は、請求実績がその請求更新のものか確認する（請求更新の詳細画面のプレビュー用）
export async function invoicePdf(targetId: string, closingId?: string): Promise<PrintedPdf | null> {
  const target = parseInvoiceTarget(targetId);
  if (!target || (closingId !== undefined && (target.kind !== "record" || !/^\d+$/.test(closingId)))) return null;
  const data = target.kind === "record" ? await confirmedInvoice(target.recordId, closingId) : await draftInvoice(target.customerCode, target.closingDate);
  return data ? renderInvoice(data) : null;
}

// 金額（DBの Decimal または数値）
type Amount = { toString(): string } | number;

type InvoiceData = {
  customerCode: string;
  customerName: string;
  periodFrom: Date | null;
  periodTo: Date;
  previousBalance: Amount;
  salesAmount: Amount;
  taxAmount: Amount;
  receiptAmount: Amount;
  billedAmount: Amount;
  vouchers: { voucher_date: Date; voucher_no: string; remarks: string | null; sales_amount: Amount; tax_amount: Amount }[];
  draft: boolean;
};

async function confirmedInvoice(recordId: bigint, closingId?: string): Promise<InvoiceData | null> {
  const record = await prisma.billing_records.findUnique({ where: { id: recordId }, include: { customers: true } });
  if (!record || (closingId !== undefined && record.closing_id.toString() !== closingId)) return null;

  const root = await prisma.customers.findUnique({
    where: { code: record.customer_code },
    include: { other_customers: { select: { code: true } } },
  });
  const groupCodes = root ? [root.code, ...root.other_customers.map((c) => c.code)] : [record.customer_code];
  const vouchers = await prisma.sales_vouchers.findMany({
    where: {
      customer_code: { in: groupCodes },
      voucher_date: {
        lte: record.period_to,
        ...(record.period_from ? { gte: record.period_from } : {}),
      },
    },
    orderBy: [{ voucher_date: "asc" }, { voucher_no: "asc" }],
  });

  return {
    customerCode: record.customer_code,
    customerName: record.customers.name1,
    periodFrom: record.period_from,
    periodTo: record.period_to,
    previousBalance: record.previous_balance,
    salesAmount: record.sales_amount,
    taxAmount: record.tax_amount,
    receiptAmount: record.receipt_amount,
    billedAmount: record.billed_amount,
    vouchers,
    draft: false,
  };
}

async function draftInvoice(customerCode: string, closingDate: string): Promise<InvoiceData | null> {
  const found = await draftInvoiceAmounts(customerCode, closingDate);
  if (!found) return null;
  const { root, amounts: a } = found;
  // 請求更新で今回の請求に入る売上伝票と同じもの（まだ請求していない、締め日以前の売上）
  const vouchers = await prisma.sales_vouchers.findMany({
    where: { customer_code: { in: a.group_codes }, is_billed: false, voucher_date: { lte: toDateOnly(closingDate) } },
    orderBy: [{ voucher_date: "asc" }, { voucher_no: "asc" }],
  });
  return {
    customerCode: root.code,
    customerName: root.name1,
    periodFrom: a.period_from,
    periodTo: a.period_to,
    previousBalance: a.previous_balance,
    salesAmount: a.sales_amount,
    taxAmount: a.tax_amount,
    receiptAmount: a.receipt_amount,
    billedAmount: a.billed_amount,
    vouchers,
    draft: true,
  };
}

async function renderInvoice(data: InvoiceData): Promise<PrintedPdf> {
  const [company, ownBank] = await Promise.all([
    prisma.company_settings.findUnique({ where: { id: 1 } }),
    prisma.banks.findFirst({ where: { is_own_company: true } }),
  ]);

  const linesHtml = data.vouchers
    .map(
      (v) => `
      <tr>
        <td>${dateStr(v.voucher_date)}</td>
        <td>${escapeHtml(v.voucher_no)}</td>
        <td>${escapeHtml(v.remarks)}</td>
        <td class="text-right">${yen(v.sales_amount)}</td>
        <td class="text-right">${yen(v.tax_amount)}</td>
        <td class="text-right">${yen(Number(v.sales_amount) + Number(v.tax_amount))}</td>
      </tr>`,
    )
    .join("");

  const periodLabel = `${data.periodFrom ? `${dateStr(data.periodFrom)} ` : ""}〜 ${dateStr(data.periodTo)}`;
  const draftNote = data.draft
    ? `<div style="margin:-12px 0 14px; text-align:center; font-size:11px; color:#b45309;">（請求更新前の仮の請求書です。請求更新までに売上・入金が増減すると金額が変わります）</div>`
    : "";

  const bodyHtml = `
    <h1 class="doc-title">請求書</h1>
    ${draftNote}
    <table class="header-table" style="margin-bottom:18px;">
      <tr>
        <td style="width:58%;">
          <div style="font-size:15px; font-weight:700; border-bottom:2px solid #1e293b; padding-bottom:6px; display:inline-block; min-width:220px;">
            ${escapeHtml(data.customerName)} 御中
          </div>
        </td>
        <td style="width:42%;">
          ${companyInfoHtml(company)}
        </td>
      </tr>
    </table>
    <table class="header-table" style="margin-bottom:14px;">
      <tr>
        <td style="width:58%;" class="muted">下記の通りご請求申し上げます。</td>
        <td style="width:42%; text-align:right;">
          <div>発行日: ${todayStr()}</div>
          <div>対象期間: ${periodLabel}</div>
        </td>
      </tr>
    </table>
    <table class="summary-table" style="margin-bottom:16px;">
      <tr>
        <th>前回請求残</th>
        <th>今回売上金額</th>
        <th>消費税額</th>
        <th>今回入金額</th>
        <th>今回御請求額</th>
      </tr>
      <tr>
        <td class="text-right">${yen(data.previousBalance)}</td>
        <td class="text-right">${yen(data.salesAmount)}</td>
        <td class="text-right">${yen(data.taxAmount)}</td>
        <td class="text-right">${yen(data.receiptAmount)}</td>
        <td class="text-right" style="font-weight:700;">${yen(data.billedAmount)}</td>
      </tr>
    </table>
    <h2 style="font-size:12px; font-weight:700; margin:0 0 6px;">今回売上明細</h2>
    <table class="lines-table">
      <thead>
        <tr>
          <th>伝票日付</th><th>伝票番号</th><th>摘要</th><th class="text-right">売上金額</th><th class="text-right">消費税額</th><th class="text-right">金額</th>
        </tr>
      </thead>
      <tbody>
        ${linesHtml || `<tr><td colspan="6" class="muted text-center">対象期間内の売上はありません</td></tr>`}
      </tbody>
    </table>
    ${bankInfoHtml(ownBank)}
  `;

  const draftMark = data.draft ? "_仮" : "";
  const html = pdfPage({ title: `請求書${draftMark}_${data.customerCode}_${dateStr(data.periodTo)}`, bodyHtml });
  const pdf = await htmlToPdfBuffer(html);
  return { pdf, filename: `invoice-${data.customerCode}-${dateStr(data.periodTo)}${data.draft ? "-draft" : ""}.pdf` };
}
