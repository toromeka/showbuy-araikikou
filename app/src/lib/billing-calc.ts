import { closingTaxAmount } from "@/lib/closing-tax";
import type { Prisma } from "@/generated/prisma/client";

type Client = Prisma.TransactionClient;

// 請求先（親の得意先）ごとの請求額の計算。請求更新（src/lib/actions/billing-closings.ts）と、
// 請求書発行の画面で請求更新の前に仮の請求書を出すとき（src/lib/invoice-lookup.ts）の両方で使う。

export type BillingRoot = {
  code: string;
  opening_balance: Prisma.Decimal | null;
  calc_method: number | null;
  rounding_method: number | null;
  other_customers: { code: string }[];
};

export type BillingAmounts = {
  group_codes: string[];
  period_from: Date | null;
  period_to: Date;
  previous_balance: number;
  sales_amount: number;
  tax_amount: number;
  receipt_amount: number;
  billed_amount: number;
  voucher_count: number;
};

export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

export function toDateOnly(d: string): Date {
  // YYYY-MM-DD をUTC日付として扱う（タイムゾーンのずれで前日/翌日にならないようにする）
  return new Date(`${d}T00:00:00.000Z`);
}

// 請求グループ（請求先の得意先と、そこへ請求をまとめる得意先）の得意先コード
export function billingGroupCodes(root: BillingRoot): string[] {
  return [root.code, ...root.other_customers.map((c) => c.code)];
}

// 直前の請求更新（取り消したものを除く）。前回請求残と、今回の対象期間の始まりを決めるのに使う
export function lastBillingRecord(client: Client, rootCode: string) {
  return client.billing_records.findFirst({
    where: { customer_code: rootCode, billing_closings: { is_reversed: false } },
    orderBy: { period_to: "desc" },
  });
}

// 基準日（締め日）までの請求額を計算する。対象は、まだ請求していない売上（基準日以前）と、前回締めの翌日〜基準日の入金。
export async function computeBillingAmounts(
  client: Client,
  root: BillingRoot,
  asOfDate: Date,
  prevRecord: Awaited<ReturnType<typeof lastBillingRecord>>,
): Promise<BillingAmounts> {
  const groupCodes = billingGroupCodes(root);
  const periodFrom = prevRecord ? addDays(prevRecord.period_to, 1) : null;
  const periodTo = asOfDate;

  const salesByRate = await client.sales_vouchers.groupBy({
    by: ["tax_rate"],
    where: {
      customer_code: { in: groupCodes },
      is_billed: false,
      voucher_date: { lte: periodTo },
    },
    _sum: { sales_amount: true, tax_amount: true },
    _count: { _all: true },
  });

  const receiptAgg = await client.receipt_vouchers.aggregate({
    where: {
      customer_code: { in: groupCodes },
      voucher_date: {
        lte: periodTo,
        ...(periodFrom ? { gte: periodFrom } : {}),
      },
    },
    _sum: { subtotal_amount: true },
  });

  const previousBalance = prevRecord ? Number(prevRecord.billed_amount) : Number(root.opening_balance ?? 0);
  const salesAmount = salesByRate.reduce((a, g) => a + Number(g._sum.sales_amount ?? 0), 0);
  const taxAmount = closingTaxAmount(
    salesByRate.map((g) => ({
      rate: Number(g.tax_rate),
      subtotal: Number(g._sum.sales_amount ?? 0),
      voucherTax: Number(g._sum.tax_amount ?? 0),
    })),
    root.calc_method,
    root.rounding_method,
  );
  const receiptAmount = Number(receiptAgg._sum.subtotal_amount ?? 0);

  return {
    group_codes: groupCodes,
    period_from: periodFrom,
    period_to: periodTo,
    previous_balance: previousBalance,
    sales_amount: salesAmount,
    tax_amount: taxAmount,
    receipt_amount: receiptAmount,
    billed_amount: previousBalance + salesAmount + taxAmount - receiptAmount,
    voucher_count: salesByRate.reduce((a, g) => a + g._count._all, 0),
  };
}
