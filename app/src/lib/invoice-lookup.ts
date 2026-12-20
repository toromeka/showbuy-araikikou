import { prisma } from "@/lib/prisma";
import { closingDateOfMonth, closingDayLabel } from "@/lib/closing-date";
import { computeBillingAmounts, lastBillingRecord, toDateOnly, type BillingAmounts } from "@/lib/billing-calc";

// 請求書発行の画面（/invoices）。得意先と月を選ぶと、その得意先の締日からその月の締め日を求め、
// - 請求更新済みなら、その請求更新の請求書（確定）
// - まだ請求更新していなければ、締め日までの内容で計算した仮の請求書
// を出す。子の得意先（請求先が別の得意先）を選んだときは、請求先の得意先の請求書になる。

// 印刷の依頼（print_jobs.target_id）とプレビューで使う請求書の指定
// - 請求更新済み: 請求実績の番号（例: "15"）
// - 請求更新前（仮）: 請求先の得意先コード@締め日（例: "0006@2026-12-20"）
export type InvoiceTarget = { kind: "record"; recordId: bigint } | { kind: "draft"; customerCode: string; closingDate: string };

const DRAFT_RE = /^([^@\s]{1,10})@(\d{4}-\d{2}-\d{2})$/;

export function draftInvoiceTargetId(customerCode: string, closingDate: string): string {
  return `${customerCode}@${closingDate}`;
}

export function parseInvoiceTarget(targetId: string): InvoiceTarget | null {
  if (/^\d+$/.test(targetId)) return { kind: "record", recordId: BigInt(targetId) };
  const m = targetId.match(DRAFT_RE);
  if (!m || Number.isNaN(toDateOnly(m[2]).getTime())) return null;
  return { kind: "draft", customerCode: m[1], closingDate: m[2] };
}

export async function defaultClosingDay(): Promise<number> {
  const company = await prisma.company_settings.findUnique({ where: { id: 1 }, select: { default_closing_day: true } });
  return company?.default_closing_day ?? 31;
}

// 請求先の得意先（親）と、請求をまとめる子の得意先（請求更新と同じく、有効な得意先だけ）
export async function billingRootOf(customerCode: string) {
  const customer = await prisma.customers.findUnique({ where: { code: customerCode }, select: { code: true, billing_customer_code: true } });
  if (!customer) return null;
  return prisma.customers.findUnique({
    where: { code: customer.billing_customer_code ?? customer.code },
    include: { other_customers: { where: { is_active: true }, select: { code: true } } },
  });
}

// 請求更新前の仮の請求書の内容。締め日がすでに請求更新済みの期間に入っている場合は null（確定した請求書を使う）
export async function draftInvoiceAmounts(rootCode: string, closingDate: string) {
  const root = await billingRootOf(rootCode);
  if (!root || root.code !== rootCode) return null;
  const date = toDateOnly(closingDate);
  const prev = await lastBillingRecord(prisma, root.code);
  if (prev && prev.period_to.getTime() >= date.getTime()) return null;
  const amounts = await computeBillingAmounts(prisma, root, date, prev);
  return { root, amounts };
}

export type InvoiceRecordRow = {
  id: string;
  periodFrom: string | null;
  periodTo: string;
  previousBalance: number;
  salesAmount: number;
  taxAmount: number;
  receiptAmount: number;
  billedAmount: number;
};

export type InvoiceLookup = {
  customer: { code: string; name: string };
  root: { code: string; name: string };
  closingDay: number;
  closingDayLabel: string;
  closingDate: string; // 選んだ月の締め日（YYYY-MM-DD）
  // confirmed: 請求更新済み / covered: この月の締め日は、別の日付で締めた請求書に含まれている / draft: 請求更新前
  status: "confirmed" | "covered" | "draft";
  records: InvoiceRecordRow[]; // confirmed・covered のときの請求書
  draft: (Omit<BillingAmounts, "period_from" | "period_to" | "group_codes"> & { periodFrom: string | null; targetId: string }) | null;
  history: InvoiceRecordRow[]; // 最近の請求書（請求更新済み）
};

const ymd = (d: Date) => d.toISOString().slice(0, 10);

function toRow(r: {
  id: bigint;
  period_from: Date | null;
  period_to: Date;
  previous_balance: unknown;
  sales_amount: unknown;
  tax_amount: unknown;
  receipt_amount: unknown;
  billed_amount: unknown;
}): InvoiceRecordRow {
  return {
    id: r.id.toString(),
    periodFrom: r.period_from ? ymd(r.period_from) : null,
    periodTo: ymd(r.period_to),
    previousBalance: Number(r.previous_balance),
    salesAmount: Number(r.sales_amount),
    taxAmount: Number(r.tax_amount),
    receiptAmount: Number(r.receipt_amount),
    billedAmount: Number(r.billed_amount),
  };
}

export async function lookupInvoice(customerCode: string, year: number, month: number): Promise<InvoiceLookup | { error: string }> {
  const customer = await prisma.customers.findUnique({ where: { code: customerCode }, select: { code: true, name1: true } });
  if (!customer) return { error: `得意先コード「${customerCode}」は登録されていません。` };
  const root = await billingRootOf(customer.code);
  if (!root) return { error: "請求先の得意先が見つかりません。" };

  const closingDay = root.closing_day ?? (await defaultClosingDay());
  const closingDate = closingDateOfMonth(closingDay, year, month);
  const monthFrom = toDateOnly(`${year}-${String(month).padStart(2, "0")}-01`);
  const monthTo = toDateOnly(closingDateOfMonth(31, year, month));
  const notReversed = { billing_closings: { is_reversed: false } };

  const [inMonth, history, prev] = await Promise.all([
    prisma.billing_records.findMany({
      where: { customer_code: root.code, ...notReversed, period_to: { gte: monthFrom, lte: monthTo } },
      orderBy: { period_to: "asc" },
    }),
    prisma.billing_records.findMany({
      where: { customer_code: root.code, ...notReversed },
      orderBy: { period_to: "desc" },
      take: 12,
    }),
    lastBillingRecord(prisma, root.code),
  ]);

  const base = {
    customer: { code: customer.code, name: customer.name1 },
    root: { code: root.code, name: root.name1 },
    closingDay,
    closingDayLabel: closingDayLabel(closingDay),
    closingDate,
    history: history.map(toRow),
  };

  // この月の中で請求更新した請求書があれば、それが確定した請求書
  if (inMonth.length > 0) return { ...base, status: "confirmed", records: inMonth.map(toRow), draft: null };

  // この月の締め日より後まで請求更新済み（基準日を変えて締めた場合など）→ 締め日を含む請求書を案内する
  const date = toDateOnly(closingDate);
  if (prev && prev.period_to.getTime() >= date.getTime()) {
    const covering = await prisma.billing_records.findFirst({
      where: {
        customer_code: root.code,
        ...notReversed,
        period_to: { gte: date },
        OR: [{ period_from: null }, { period_from: { lte: date } }],
      },
      orderBy: { period_to: "asc" },
    });
    return { ...base, status: "covered", records: covering ? [toRow(covering)] : [], draft: null };
  }

  // まだ請求更新していない → 締め日までの内容で仮の請求書
  const a = await computeBillingAmounts(prisma, root, date, prev);
  return {
    ...base,
    status: "draft",
    records: [],
    draft: {
      periodFrom: a.period_from ? ymd(a.period_from) : null,
      previous_balance: a.previous_balance,
      sales_amount: a.sales_amount,
      tax_amount: a.tax_amount,
      receipt_amount: a.receipt_amount,
      billed_amount: a.billed_amount,
      voucher_count: a.voucher_count,
      targetId: draftInvoiceTargetId(root.code, closingDate),
    },
  };
}
