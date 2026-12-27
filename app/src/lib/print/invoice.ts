import { prisma } from "@/lib/prisma";
import type { PrintedPdf } from "@/lib/pdf";
import { dateStr, htmlToPdfBuffer } from "@/lib/pdf";
import type { Prisma } from "@/generated/prisma/client";
import { toDateOnly } from "@/lib/billing-calc";
import { draftInvoiceAmounts, parseInvoiceTarget } from "@/lib/invoice-lookup";
import { invoiceHtml, type InvoiceLayoutData, type InvoiceLine } from "@/lib/print/invoice-layout";

// 「請求書」PDF。レイアウトは今お使いの請求書（旧システムの印刷物）に合わせたもの（src/lib/print/invoice-layout.ts）。
// targetId は src/lib/invoice-lookup.ts の InvoiceTarget の形式:
// - 請求実績の番号: 請求更新済みの請求書。売上の明細は、この請求グループ（得意先＋請求先をまとめた子会社群）に属し、
//   かつこの実績の対象期間（period_from〜period_to）に入る売上伝票を再集計して表示する。これは請求更新の取り消し処理
//   （reverseBillingClosing）が対象伝票を再特定するのに使っているのと同じ絞り込み条件で、
//   中間テーブルを持たずに「この請求に何が含まれていたか」を後から正確に再現できる。
// - 得意先コード@締め日: 請求更新前の仮の請求書。請求更新と同じ計算で、締め日までの内容を出す。
// closingId を指定した場合は、請求実績がその請求更新のものか確認する（請求更新の詳細画面のプレビュー用）
export async function invoicePdf(targetId: string, closingId?: string): Promise<PrintedPdf | null> {
  const found = await invoiceHtmlFor(targetId, closingId);
  if (!found) return null;
  const pdf = await htmlToPdfBuffer(found.html, { top: "0", right: "0", bottom: "0", left: "0" });
  return { pdf, filename: found.filename };
}

// PDFにする前のHTML（動作確認のスクリプトからも使う）
export async function invoiceHtmlFor(targetId: string, closingId?: string): Promise<{ html: string; filename: string } | null> {
  const target = parseInvoiceTarget(targetId);
  if (!target || (closingId !== undefined && (target.kind !== "record" || !/^\d+$/.test(closingId)))) return null;
  const data = target.kind === "record" ? await confirmedInvoice(target.recordId, closingId) : await draftInvoice(target.customerCode, target.closingDate);
  return data ? renderInvoice(data) : null;
}

type InvoiceData = Omit<InvoiceLayoutData, "lines" | "taxRates"> & {
  groupCodes: string[];
  periodFrom: Date | null;
  // 売上伝票の対象（請求更新済みは期間で、仮の請求書はまだ請求していない締め日以前の売上で絞る）
  salesWhere: Prisma.sales_vouchersWhereInput;
};

type CustomerHead = { code: string; name1: string; honorific: string | null; postal_code: string | null; address1: string | null; address2: string | null };

function customerFields(c: CustomerHead) {
  return {
    customerCode: c.code,
    customerName: c.name1,
    customerHonorific: c.honorific,
    customerPostalCode: c.postal_code,
    customerAddress: [c.address1, c.address2].filter(Boolean).join(" "),
  };
}

async function confirmedInvoice(recordId: bigint, closingId?: string): Promise<InvoiceData | null> {
  const record = await prisma.billing_records.findUnique({ where: { id: recordId }, include: { customers: true } });
  if (!record || (closingId !== undefined && record.closing_id.toString() !== closingId)) return null;

  const root = await prisma.customers.findUnique({
    where: { code: record.customer_code },
    include: { other_customers: { select: { code: true } } },
  });
  const groupCodes = root ? [root.code, ...root.other_customers.map((c) => c.code)] : [record.customer_code];
  return {
    ...customerFields(record.customers),
    groupCodes,
    periodFrom: record.period_from,
    periodTo: record.period_to,
    previousBalance: record.previous_balance,
    salesAmount: record.sales_amount,
    taxAmount: record.tax_amount,
    receiptAmount: record.receipt_amount,
    billedAmount: record.billed_amount,
    salesWhere: {
      customer_code: { in: groupCodes },
      voucher_date: { lte: record.period_to, ...(record.period_from ? { gte: record.period_from } : {}) },
    },
    draft: false,
  };
}

async function draftInvoice(customerCode: string, closingDate: string): Promise<InvoiceData | null> {
  const found = await draftInvoiceAmounts(customerCode, closingDate);
  if (!found) return null;
  const { root, amounts: a } = found;
  return {
    ...customerFields(root),
    groupCodes: a.group_codes,
    periodFrom: a.period_from,
    periodTo: a.period_to,
    previousBalance: a.previous_balance,
    salesAmount: a.sales_amount,
    taxAmount: a.tax_amount,
    receiptAmount: a.receipt_amount,
    billedAmount: a.billed_amount,
    // 請求更新で今回の請求に入る売上伝票と同じもの（まだ請求していない、締め日以前の売上）
    salesWhere: { customer_code: { in: a.group_codes }, is_billed: false, voucher_date: { lte: toDateOnly(closingDate) } },
    draft: true,
  };
}

// 明細: 見本の請求書と同じく、先に今回の入金（入金伝票の明細ごとに 振込・手数料 など）、
// 続けて売上伝票の明細行を、日付・伝票番号・行番号の順に並べる。
// 入金は請求更新の御入金額と同じ範囲（前回締めの翌日〜締め日）の入金伝票。
async function invoiceLines(data: InvoiceData): Promise<{ lines: InvoiceLine[]; taxRates: number[] }> {
  const [receipts, sales] = await Promise.all([
    prisma.receipt_vouchers.findMany({
      where: {
        customer_code: { in: data.groupCodes },
        voucher_date: { lte: data.periodTo, ...(data.periodFrom ? { gte: data.periodFrom } : {}) },
      },
      include: { receipt_voucher_lines: { orderBy: { line_no: "asc" } } },
      orderBy: [{ voucher_date: "asc" }, { voucher_no: "asc" }],
    }),
    prisma.sales_vouchers.findMany({
      where: data.salesWhere,
      include: { sales_voucher_lines: { orderBy: { line_no: "asc" } } },
      orderBy: [{ voucher_date: "asc" }, { voucher_no: "asc" }],
    }),
  ]);

  const lines: InvoiceLine[] = [];
  for (const r of receipts) {
    for (const l of r.receipt_voucher_lines) {
      lines.push({
        date: r.voucher_date,
        voucherNo: r.voucher_no,
        name: receiptLabel(l.category ?? l.note),
        spec: null,
        quantity: null,
        unit: null,
        price: null,
        amount: l.amount,
        note: null,
        note2: null,
      });
    }
  }
  for (const v of sales) {
    for (const l of v.sales_voucher_lines) {
      lines.push({
        date: v.voucher_date,
        voucherNo: v.voucher_no,
        name: l.product_name,
        spec: l.spec,
        // 数量0で金額も無い行（文字だけの行）は、数量も空けて印刷する
        quantity: Number(l.quantity) === 0 && l.sale_amount === null ? null : l.quantity,
        unit: l.unit,
        price: l.sale_price,
        amount: l.sale_amount,
        note: l.note,
        note2: l.note2,
      });
    }
  }
  const taxRates = [...new Set(sales.map((v) => Number(v.tax_rate)))];
  return { lines, taxRates };
}

// 入金の種別（2文字のものは見本と同じく「振　込」のように間を空ける）
function receiptLabel(s: string | null): string | null {
  const t = s?.trim();
  if (!t) return null;
  return [...t].length === 2 ? [...t].join("　") : t;
}

async function renderInvoice(data: InvoiceData): Promise<{ html: string; filename: string }> {
  const [company, ownBank, { lines, taxRates }] = await Promise.all([
    prisma.company_settings.findUnique({ where: { id: 1 } }),
    prisma.banks.findFirst({ where: { is_own_company: true } }),
    invoiceLines(data),
  ]);
  const html = invoiceHtml({ ...data, lines, taxRates }, company, ownBank);
  return { html, filename: `invoice-${data.customerCode}-${dateStr(data.periodTo)}${data.draft ? "-draft" : ""}.pdf` };
}
