"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { acquireClosingLock } from "@/lib/closing-lock";
import { computeBillingAmounts, lastBillingRecord, toDateOnly } from "@/lib/billing-calc";
import { BatchPreviewRollback, batchSteps, type BatchResult, type BatchStepSummary } from "@/lib/closing-batch";
import { todayInJapan } from "@/lib/closing-date";
import type { Prisma } from "@/generated/prisma/client";

type TxClient = Prisma.TransactionClient;

export type ClosingDayFilter = number | "all";

export type BillingPreviewItem = {
  customer_code: string;
  customer_name: string;
  group_codes: string[];
  period_from: string | null;
  period_to: string;
  previous_balance: number;
  sales_amount: number;
  tax_amount: number;
  receipt_amount: number;
  billed_amount: number;
  voucher_count: number;
};

export type BillingPreviewResult = {
  items: BillingPreviewItem[];
  skippedZeroCount: number;
  skippedClosedCount: number;
  error?: string;
};

async function computeItems(
  client: TxClient,
  closingDay: ClosingDayFilter,
  asOfDateStr: string,
): Promise<{ items: BillingPreviewItem[]; skippedZeroCount: number; skippedClosedCount: number }> {
  const asOfDate = toDateOnly(asOfDateStr);

  const companySettings = await client.company_settings.findUnique({ where: { id: 1 } });
  const defaultClosingDay = companySettings?.default_closing_day ?? 31;

  const rootCustomers = await client.customers.findMany({
    where: { is_active: true, billing_customer_code: null },
    include: { other_customers: { where: { is_active: true }, select: { code: true } } },
    orderBy: { code: "asc" },
  });

  const items: BillingPreviewItem[] = [];
  let skippedZeroCount = 0;
  let skippedClosedCount = 0;

  for (const root of rootCustomers) {
    const effectiveClosingDay = root.closing_day ?? defaultClosingDay;
    if (closingDay !== "all" && effectiveClosingDay !== closingDay) continue;

    const prevRecord = await lastBillingRecord(client, root.code);

    // 基準日が前回締めの終了日以前なら、その期間は締め済み。もう一度締めると前回請求残だけの
    // 実績（＝同じ金額の請求書）が重複して作られてしまうため対象外にする。
    if (prevRecord && asOfDate.getTime() <= prevRecord.period_to.getTime()) {
      skippedClosedCount += 1;
      continue;
    }

    const a = await computeBillingAmounts(client, root, asOfDate, prevRecord);

    if (a.previous_balance === 0 && a.sales_amount === 0 && a.tax_amount === 0 && a.receipt_amount === 0) {
      skippedZeroCount += 1;
      continue;
    }

    items.push({
      customer_code: root.code,
      customer_name: root.name1,
      group_codes: a.group_codes,
      period_from: a.period_from ? a.period_from.toISOString().slice(0, 10) : null,
      period_to: a.period_to.toISOString().slice(0, 10),
      previous_balance: a.previous_balance,
      sales_amount: a.sales_amount,
      tax_amount: a.tax_amount,
      receipt_amount: a.receipt_amount,
      billed_amount: a.billed_amount,
      voucher_count: a.voucher_count,
    });
  }

  return { items, skippedZeroCount, skippedClosedCount };
}

export async function previewBillingClosing(
  closingDay: ClosingDayFilter,
  asOfDate: string,
): Promise<BillingPreviewResult> {
  const session = await auth();
  if (!session?.user) return { items: [], skippedZeroCount: 0, skippedClosedCount: 0, error: "ログインが必要です。" };
  if (!asOfDate) return { items: [], skippedZeroCount: 0, skippedClosedCount: 0, error: "基準日を入力してください。" };

  return computeItems(prisma, closingDay, asOfDate);
}

export type BillingClosingActionResult = { id?: string; error?: string };

const BILLING_CLOSING_LOCK_KEY = "billing_closing";

// 1回分の請求更新（締日・基準日）を、渡されたトランザクションの中で実行する。対象が無ければ何もしない
async function runBillingClosingStep(tx: TxClient, closingDay: ClosingDayFilter, asOfDate: string, userId: string | null) {
  const { items, skippedClosedCount } = await computeItems(tx, closingDay, asOfDate);
  if (items.length === 0) return { closingId: null, items, skippedClosedCount };

  const closing = await tx.billing_closings.create({
    data: {
      closing_day: closingDay === "all" ? 0 : closingDay,
      as_of_date: toDateOnly(asOfDate),
      executed_by: userId,
    },
  });

  for (const item of items) {
    await tx.billing_records.create({
      data: {
        closing_id: closing.id,
        customer_code: item.customer_code,
        period_from: item.period_from ? toDateOnly(item.period_from) : null,
        period_to: toDateOnly(item.period_to),
        previous_balance: item.previous_balance,
        sales_amount: item.sales_amount,
        tax_amount: item.tax_amount,
        receipt_amount: item.receipt_amount,
        billed_amount: item.billed_amount,
      },
    });

    await tx.sales_vouchers.updateMany({
      where: {
        customer_code: { in: item.group_codes },
        is_billed: false,
        voucher_date: { lte: toDateOnly(item.period_to) },
      },
      data: { is_billed: true },
    });
  }
  return { closingId: closing.id, items, skippedClosedCount };
}

export async function executeBillingClosing(
  closingDay: ClosingDayFilter,
  asOfDate: string,
): Promise<BillingClosingActionResult> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };
  const userId: string | null = session.user.id ?? null;
  if (!asOfDate) return { error: "基準日を入力してください。" };

  try {
    const closingId = await prisma.$transaction(async (tx) => {
      await acquireClosingLock(tx, BILLING_CLOSING_LOCK_KEY);
      const { closingId } = await runBillingClosingStep(tx, closingDay, asOfDate, userId);
      if (closingId === null) {
        throw new Error("対象となる得意先がありません（未請求の売上・残高がある得意先が見つからないか、指定の基準日までは締め済みです）。");
      }
      return closingId;
    });

    revalidatePath("/billing-closings");
    return { id: closingId.toString() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "請求更新の実行に失敗しました。" };
  }
}

// ---------------------------------------------------------------------------
// まとめて実行: 開始の月〜終了の月の締め日ごとに、古い順に請求更新を続けて行う（src/lib/closing-batch.ts）。
// 得意先ごとに、その得意先（請求先）の締日の締め日で締める（締日「すべて」のときも、締日ごとに分けて締める）。
// 締め日ごとに1件の請求更新になるので、履歴に月ごとに残り、新しいものから順に取り消せる。
// 全部を1つのトランザクションで行い、途中で失敗したら何も締めない。
// ---------------------------------------------------------------------------

async function closingDaysOf(tx: TxClient, closingDay: ClosingDayFilter): Promise<number[]> {
  if (closingDay !== "all") return [closingDay];
  const settings = await tx.company_settings.findUnique({ where: { id: 1 } });
  const customers = await tx.customers.findMany({
    where: { is_active: true, billing_customer_code: null },
    select: { closing_day: true },
  });
  return [...new Set(customers.map((c) => c.closing_day ?? settings?.default_closing_day ?? 31))].sort((a, b) => a - b);
}

async function runBillingClosingBatch(
  tx: TxClient,
  closingDay: ClosingDayFilter,
  fromMonth: string,
  toMonth: string,
  userId: string | null,
): Promise<BatchResult> {
  const t = todayInJapan();
  const today = `${t.y}-${String(t.m).padStart(2, "0")}-${String(t.d).padStart(2, "0")}`;
  const plan = batchSteps(await closingDaysOf(tx, closingDay), fromMonth, toMonth, today);
  if (plan.error) return { steps: [], excludedFuture: [], error: plan.error };
  const steps: BatchStepSummary[] = [];
  for (const step of plan.steps) {
    const r = await runBillingClosingStep(tx, step.closingDay, step.asOfDate, userId);
    const sum = (f: (i: BillingPreviewItem) => number) => r.items.reduce((a, i) => a + f(i), 0);
    steps.push({
      closing_day: step.closingDay,
      as_of_date: step.asOfDate,
      count: r.items.length,
      skipped_closed: r.skippedClosedCount,
      previous_balance: sum((i) => i.previous_balance),
      amount: sum((i) => i.sales_amount),
      tax_amount: sum((i) => i.tax_amount),
      paid_amount: sum((i) => i.receipt_amount),
      balance: sum((i) => i.billed_amount),
      ...(r.closingId !== null ? { closing_id: r.closingId.toString() } : {}),
      items: r.items.map((i) => ({
        code: i.customer_code,
        name: i.customer_name,
        previous_balance: i.previous_balance,
        amount: i.sales_amount,
        tax_amount: i.tax_amount,
        paid_amount: i.receipt_amount,
        balance: i.billed_amount,
      })),
    });
  }
  return { steps, excludedFuture: plan.excludedFuture };
}

const BATCH_TX = { timeout: 10 * 60 * 1000, maxWait: 30 * 1000 };

// まとめて実行のプレビュー。実際に締めてみて結果を集め、最後に取り消す（DBには何も残らない）
export async function previewBillingClosingBatch(closingDay: ClosingDayFilter, fromMonth: string, toMonth: string): Promise<BatchResult> {
  const session = await auth();
  if (!session?.user) return { steps: [], excludedFuture: [], error: "ログインが必要です。" };
  let excludedFuture: BatchResult["excludedFuture"] = [];
  try {
    await prisma.$transaction(async (tx) => {
      const r = await runBillingClosingBatch(tx, closingDay, fromMonth, toMonth, null);
      if (r.error) throw new Error(r.error);
      excludedFuture = r.excludedFuture;
      throw new BatchPreviewRollback(r.steps);
    }, BATCH_TX);
    return { steps: [], excludedFuture: [] };
  } catch (e) {
    if (e instanceof BatchPreviewRollback) return { steps: e.result, excludedFuture };
    return { steps: [], excludedFuture: [], error: e instanceof Error ? e.message : "集計に失敗しました。" };
  }
}

export async function executeBillingClosingBatch(closingDay: ClosingDayFilter, fromMonth: string, toMonth: string): Promise<BatchResult> {
  const session = await auth();
  if (!session?.user) return { steps: [], excludedFuture: [], error: "ログインが必要です。" };
  const userId: string | null = session.user.id ?? null;
  try {
    const r = await prisma.$transaction(async (tx) => {
      await acquireClosingLock(tx, BILLING_CLOSING_LOCK_KEY);
      const r = await runBillingClosingBatch(tx, closingDay, fromMonth, toMonth, userId);
      if (r.error) throw new Error(r.error);
      if (!r.steps.some((s) => s.count > 0)) {
        throw new Error("締める得意先がありません（指定の月まで締め済みか、未請求の売上・残高がある得意先が見つかりません）。");
      }
      return r;
    }, BATCH_TX);
    revalidatePath("/billing-closings");
    return r;
  } catch (e) {
    return { steps: [], excludedFuture: [], error: e instanceof Error ? e.message : "請求更新の実行に失敗しました。" };
  }
}

export async function reverseBillingClosing(id: string): Promise<{ error?: string }> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };

  const closing = await prisma.billing_closings.findUnique({
    where: { id: BigInt(id) },
    include: { billing_records: true },
  });
  if (!closing) return { error: "対象の請求更新履歴が見つかりません。" };
  if (closing.is_reversed) return { error: "この請求更新はすでに取り消し済みです。" };

  try {
    await prisma.$transaction(async (tx) => {
      await acquireClosingLock(tx, BILLING_CLOSING_LOCK_KEY);
      // 取り消せるのは、各得意先の一番新しい請求更新だけ。後にある請求更新の「前回残高」は、この請求更新の
      // 金額を引き継いで計算されているため、古いものだけを取り消すと残高の繰り越しが食い違ってしまう。
      if (closing.billing_records.length > 0) {
        const later = await tx.billing_records.findFirst({
          where: {
            closing_id: { not: closing.id },
            billing_closings: { is_reversed: false },
            OR: closing.billing_records.map((r) => ({ customer_code: r.customer_code, period_to: { gt: r.period_to } })),
          },
          orderBy: { period_to: "desc" },
        });
        if (later) {
          throw new Error(
            `この請求更新より後に、同じ得意先（${later.customer_code}）の請求更新（基準日 ${later.period_to.toISOString().slice(0, 10).replaceAll("-", "/")}）があります。新しいものから順に取り消してください。`,
          );
        }
      }
      for (const record of closing.billing_records) {
        const root = await tx.customers.findUnique({
          where: { code: record.customer_code },
          include: { other_customers: { select: { code: true } } },
        });
        const groupCodes = root ? [root.code, ...root.other_customers.map((c) => c.code)] : [record.customer_code];

        await tx.sales_vouchers.updateMany({
          where: {
            customer_code: { in: groupCodes },
            is_billed: true,
            voucher_date: {
              lte: record.period_to,
              ...(record.period_from ? { gte: record.period_from } : {}),
            },
          },
          data: { is_billed: false },
        });
      }

      await tx.billing_closings.update({
        where: { id: BigInt(id) },
        data: { is_reversed: true },
      });
    });

    revalidatePath("/billing-closings");
    revalidatePath(`/billing-closings/${id}`);
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : "取り消しに失敗しました。" };
  }
}
