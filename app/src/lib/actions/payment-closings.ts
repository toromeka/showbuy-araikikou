"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { getCurrentUser, isAdmin } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { acquireClosingLock } from "@/lib/closing-lock";
import { closingTaxAmount } from "@/lib/closing-tax";
import { BatchPreviewRollback, batchSteps, type BatchResult, type BatchStepSummary } from "@/lib/closing-batch";
import { todayInJapan } from "@/lib/closing-date";
import type { Prisma } from "@/generated/prisma/client";
import { orphanSettledWhere } from "@/lib/payment-repair";

type TxClient = Prisma.TransactionClient;

export type ClosingDayFilter = number | "all";

export type PaymentPreviewItem = {
  supplier_code: string;
  supplier_name: string;
  period_from: string | null;
  period_to: string;
  previous_balance: number;
  purchase_amount: number;
  tax_amount: number;
  payment_amount: number;
  payable_amount: number;
  voucher_count: number;
};

export type PaymentPreviewResult = {
  items: PaymentPreviewItem[];
  skippedZeroCount: number;
  skippedClosedCount: number;
  error?: string;
};

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

function toDateOnly(d: string): Date {
  return new Date(`${d}T00:00:00.000Z`);
}

async function computeItems(
  client: TxClient,
  closingDay: ClosingDayFilter,
  asOfDateStr: string,
): Promise<{ items: PaymentPreviewItem[]; skippedZeroCount: number; skippedClosedCount: number }> {
  const asOfDate = toDateOnly(asOfDateStr);

  const companySettings = await client.company_settings.findUnique({ where: { id: 1 } });
  const defaultClosingDay = companySettings?.default_closing_day ?? 31;
  // 集計開始日より前の仕入伝票・支払伝票（旧残高を合わせるための伝票など）は仕入金額・支払額に含めない
  const paymentStart = companySettings?.payment_start_date ?? null;

  const suppliers = await client.suppliers.findMany({
    where: { is_active: true },
    orderBy: { code: "asc" },
  });

  const items: PaymentPreviewItem[] = [];
  let skippedZeroCount = 0;
  let skippedClosedCount = 0;

  for (const supplier of suppliers) {
    const effectiveClosingDay = supplier.closing_day ?? defaultClosingDay;
    if (closingDay !== "all" && effectiveClosingDay !== closingDay) continue;

    const prevRecord = await client.payment_records.findFirst({
      where: { supplier_code: supplier.code, payment_closings: { is_reversed: false } },
      orderBy: { period_to: "desc" },
    });

    // 基準日が前回締めの終了日以前なら、その期間は締め済み。もう一度締めると前回請求残だけの
    // 実績（＝同じ金額の請求書）が重複して作られてしまうため対象外にする。
    if (prevRecord && asOfDate.getTime() <= prevRecord.period_to.getTime()) {
      skippedClosedCount += 1;
      continue;
    }

    const periodFrom = prevRecord ? addDays(prevRecord.period_to, 1) : null;
    const periodTo = asOfDate;

    const purchaseByRate = await client.purchase_vouchers.groupBy({
      by: ["tax_rate"],
      where: {
        supplier_code: supplier.code,
        is_settled: false,
        voucher_date: { lte: periodTo, ...(paymentStart ? { gte: paymentStart } : {}) },
      },
      _sum: { subtotal_amount: true, tax_amount: true },
      _count: { _all: true },
    });

    const paymentFrom =
      periodFrom && paymentStart ? (periodFrom > paymentStart ? periodFrom : paymentStart) : (periodFrom ?? paymentStart);
    const paymentAgg = await client.payment_vouchers.aggregate({
      where: {
        supplier_code: supplier.code,
        voucher_date: {
          lte: periodTo,
          ...(paymentFrom ? { gte: paymentFrom } : {}),
        },
      },
      _sum: { subtotal_amount: true },
    });

    const previousBalance = prevRecord ? Number(prevRecord.payable_amount) : Number(supplier.opening_balance ?? 0);
    const purchaseAmount = purchaseByRate.reduce((a, g) => a + Number(g._sum.subtotal_amount ?? 0), 0);
    const taxAmount = closingTaxAmount(
      purchaseByRate.map((g) => ({
        rate: Number(g.tax_rate),
        subtotal: Number(g._sum.subtotal_amount ?? 0),
        voucherTax: Number(g._sum.tax_amount ?? 0),
      })),
      supplier.calc_method,
      supplier.rounding_method,
    );
    const paymentAmount = Number(paymentAgg._sum.subtotal_amount ?? 0);
    const payableAmount = previousBalance + purchaseAmount + taxAmount - paymentAmount;

    if (previousBalance === 0 && purchaseAmount === 0 && taxAmount === 0 && paymentAmount === 0) {
      skippedZeroCount += 1;
      continue;
    }

    items.push({
      supplier_code: supplier.code,
      supplier_name: supplier.name1,
      period_from: periodFrom ? periodFrom.toISOString().slice(0, 10) : null,
      period_to: periodTo.toISOString().slice(0, 10),
      previous_balance: previousBalance,
      purchase_amount: purchaseAmount,
      tax_amount: taxAmount,
      payment_amount: paymentAmount,
      payable_amount: payableAmount,
      voucher_count: purchaseByRate.reduce((a, g) => a + g._count._all, 0),
    });
  }

  return { items, skippedZeroCount, skippedClosedCount };
}

export async function previewPaymentClosing(
  closingDay: ClosingDayFilter,
  asOfDate: string,
): Promise<PaymentPreviewResult> {
  const session = await auth();
  if (!session?.user) return { items: [], skippedZeroCount: 0, skippedClosedCount: 0, error: "ログインが必要です。" };
  if (!asOfDate) return { items: [], skippedZeroCount: 0, skippedClosedCount: 0, error: "基準日を入力してください。" };

  return computeItems(prisma, closingDay, asOfDate);
}

export type PaymentClosingActionResult = { id?: string; error?: string };

const PAYMENT_CLOSING_LOCK_KEY = "payment_closing";

// 1回分の仕入支払更新（締日・基準日）を、渡されたトランザクションの中で実行する。対象が無ければ何もしない
async function runPaymentClosingStep(tx: TxClient, closingDay: ClosingDayFilter, asOfDate: string, userId: string | null) {
  const { items, skippedClosedCount } = await computeItems(tx, closingDay, asOfDate);
  if (items.length === 0) return { closingId: null, items, skippedClosedCount };

  const closing = await tx.payment_closings.create({
    data: {
      closing_day: closingDay === "all" ? 0 : closingDay,
      as_of_date: toDateOnly(asOfDate),
      executed_by: userId,
    },
  });

  for (const item of items) {
    await tx.payment_records.create({
      data: {
        closing_id: closing.id,
        supplier_code: item.supplier_code,
        period_from: item.period_from ? toDateOnly(item.period_from) : null,
        period_to: toDateOnly(item.period_to),
        previous_balance: item.previous_balance,
        purchase_amount: item.purchase_amount,
        tax_amount: item.tax_amount,
        payment_amount: item.payment_amount,
        payable_amount: item.payable_amount,
      },
    });

    await tx.purchase_vouchers.updateMany({
      where: {
        supplier_code: item.supplier_code,
        is_settled: false,
        voucher_date: { lte: toDateOnly(item.period_to) },
      },
      data: { is_settled: true },
    });
  }
  return { closingId: closing.id, items, skippedClosedCount };
}

export async function executePaymentClosing(
  closingDay: ClosingDayFilter,
  asOfDate: string,
): Promise<PaymentClosingActionResult> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };
  const userId: string | null = session.user.id ?? null;
  if (!asOfDate) return { error: "基準日を入力してください。" };

  try {
    const closingId = await prisma.$transaction(async (tx) => {
      await acquireClosingLock(tx, PAYMENT_CLOSING_LOCK_KEY);
      const { closingId } = await runPaymentClosingStep(tx, closingDay, asOfDate, userId);
      if (closingId === null) {
        throw new Error("対象となる仕入先がありません（未払の仕入・残高がある仕入先が見つからないか、指定の基準日までは締め済みです）。");
      }
      return closingId;
    });

    revalidatePath("/payment-closings");
    return { id: closingId.toString() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "仕入支払更新の実行に失敗しました。" };
  }
}

// ---------------------------------------------------------------------------
// まとめて実行: 開始の月〜終了の月の締め日ごとに、古い順に仕入支払更新を続けて行う（src/lib/closing-batch.ts）。
// 仕入先ごとに、その仕入先の締日の締め日で締める（締日「すべて」のときも、締日ごとに分けて締める）。
// 締め日ごとに1件の仕入支払更新になるので、履歴に月ごとに残り、新しいものから順に取り消せる。
// 全部を1つのトランザクションで行い、途中で失敗したら何も締めない。
// ---------------------------------------------------------------------------

async function closingDaysOf(tx: TxClient, closingDay: ClosingDayFilter): Promise<number[]> {
  if (closingDay !== "all") return [closingDay];
  const settings = await tx.company_settings.findUnique({ where: { id: 1 } });
  const suppliers = await tx.suppliers.findMany({ where: { is_active: true }, select: { closing_day: true } });
  return [...new Set(suppliers.map((s) => s.closing_day ?? settings?.default_closing_day ?? 31))].sort((a, b) => a - b);
}

async function runPaymentClosingBatch(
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
    const r = await runPaymentClosingStep(tx, step.closingDay, step.asOfDate, userId);
    const sum = (f: (i: PaymentPreviewItem) => number) => r.items.reduce((a, i) => a + f(i), 0);
    steps.push({
      closing_day: step.closingDay,
      as_of_date: step.asOfDate,
      count: r.items.length,
      skipped_closed: r.skippedClosedCount,
      previous_balance: sum((i) => i.previous_balance),
      amount: sum((i) => i.purchase_amount),
      tax_amount: sum((i) => i.tax_amount),
      paid_amount: sum((i) => i.payment_amount),
      balance: sum((i) => i.payable_amount),
      ...(r.closingId !== null ? { closing_id: r.closingId.toString() } : {}),
      items: r.items.map((i) => ({
        code: i.supplier_code,
        name: i.supplier_name,
        previous_balance: i.previous_balance,
        amount: i.purchase_amount,
        tax_amount: i.tax_amount,
        paid_amount: i.payment_amount,
        balance: i.payable_amount,
      })),
    });
  }
  return { steps, excludedFuture: plan.excludedFuture };
}

const BATCH_TX = { timeout: 10 * 60 * 1000, maxWait: 30 * 1000 };

// まとめて実行のプレビュー。実際に締めてみて結果を集め、最後に取り消す（DBには何も残らない）
export async function previewPaymentClosingBatch(closingDay: ClosingDayFilter, fromMonth: string, toMonth: string): Promise<BatchResult> {
  const session = await auth();
  if (!session?.user) return { steps: [], excludedFuture: [], error: "ログインが必要です。" };
  let excludedFuture: BatchResult["excludedFuture"] = [];
  try {
    await prisma.$transaction(async (tx) => {
      const r = await runPaymentClosingBatch(tx, closingDay, fromMonth, toMonth, null);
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

export async function executePaymentClosingBatch(closingDay: ClosingDayFilter, fromMonth: string, toMonth: string): Promise<BatchResult> {
  const session = await auth();
  if (!session?.user) return { steps: [], excludedFuture: [], error: "ログインが必要です。" };
  const userId: string | null = session.user.id ?? null;
  try {
    const r = await prisma.$transaction(async (tx) => {
      await acquireClosingLock(tx, PAYMENT_CLOSING_LOCK_KEY);
      const r = await runPaymentClosingBatch(tx, closingDay, fromMonth, toMonth, userId);
      if (r.error) throw new Error(r.error);
      if (!r.steps.some((s) => s.count > 0)) {
        throw new Error("締める仕入先がありません（指定の月まで締め済みか、未払の仕入・残高がある仕入先が見つかりません）。");
      }
      return r;
    }, BATCH_TX);
    revalidatePath("/payment-closings");
    return r;
  } catch (e) {
    return { steps: [], excludedFuture: [], error: e instanceof Error ? e.message : "仕入支払更新の実行に失敗しました。" };
  }
}

// ---------------------------------------------------------------------------
// データ移行で「支払更新済み」にした仕入伝票を未払に戻す。
// データ移行では支払伝票が無かったため、各仕入先の直近の締めまでの仕入伝票を、仕入支払更新の実績を作らずに
// 支払更新済みにしている。支払伝票を後から取り込んで仕入支払更新をやり直すには、それらを未払に戻す必要がある。
// 対象は、集計開始日以降の日付で、取り消されていない仕入支払更新のどの期間にも入っていない支払更新済みの仕入伝票。
// ---------------------------------------------------------------------------

export async function unsettleOrphanPurchases(): Promise<{ count?: number; error?: string }> {
  const me = await getCurrentUser();
  if (!me) return { error: "ログインが必要です。" };
  if (!isAdmin(me)) return { error: "この操作は管理者のみできます。" };
  try {
    const count = await prisma.$transaction(async (tx) => {
      await acquireClosingLock(tx, PAYMENT_CLOSING_LOCK_KEY);
      const settings = await tx.company_settings.findUnique({ where: { id: 1 }, select: { payment_start_date: true } });
      if (!settings?.payment_start_date) throw new Error("先に集計開始日を設定してください。");
      return tx.$executeRaw`UPDATE purchase_vouchers pv SET is_settled = false, updated_at = now() WHERE ${orphanSettledWhere(settings.payment_start_date)}`;
    });
    revalidatePath("/payment-closings/new");
    return { count };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "未払に戻せませんでした。" };
  }
}

// 仕入・支払の集計開始日の変更（管理者のみ）。空にすると解除
export async function updatePaymentStartDate(date: string): Promise<{ error?: string }> {
  const me = await getCurrentUser();
  if (!me) return { error: "ログインが必要です。" };
  if (!isAdmin(me)) return { error: "集計開始日は管理者のみ変更できます。" };
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "日付が正しくありません。" };
  const value = date ? toDateOnly(date) : null;
  const updated = await prisma.company_settings.updateMany({ where: { id: 1 }, data: { payment_start_date: value } });
  if (updated.count === 0) return { error: "先に「自社情報」を登録してください。" };
  revalidatePath("/payment-closings/new");
  revalidatePath("/daily-import");
  return {};
}

export async function reversePaymentClosing(id: string): Promise<{ error?: string }> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };

  const closing = await prisma.payment_closings.findUnique({
    where: { id: BigInt(id) },
    include: { payment_records: true },
  });
  if (!closing) return { error: "対象の仕入支払更新履歴が見つかりません。" };
  if (closing.is_reversed) return { error: "この仕入支払更新はすでに取り消し済みです。" };

  try {
    await prisma.$transaction(async (tx) => {
      await acquireClosingLock(tx, PAYMENT_CLOSING_LOCK_KEY);
      // 取り消せるのは、各仕入先の一番新しい仕入支払更新だけ。後にある仕入支払更新の「前回残高」は、この仕入支払更新の
      // 金額を引き継いで計算されているため、古いものだけを取り消すと残高の繰り越しが食い違ってしまう。
      if (closing.payment_records.length > 0) {
        const later = await tx.payment_records.findFirst({
          where: {
            closing_id: { not: closing.id },
            payment_closings: { is_reversed: false },
            OR: closing.payment_records.map((r) => ({ supplier_code: r.supplier_code, period_to: { gt: r.period_to } })),
          },
          orderBy: { period_to: "desc" },
        });
        if (later) {
          throw new Error(
            `この仕入支払更新より後に、同じ仕入先（${later.supplier_code}）の仕入支払更新（基準日 ${later.period_to.toISOString().slice(0, 10).replaceAll("-", "/")}）があります。新しいものから順に取り消してください。`,
          );
        }
      }
      for (const record of closing.payment_records) {
        await tx.purchase_vouchers.updateMany({
          where: {
            supplier_code: record.supplier_code,
            is_settled: true,
            voucher_date: {
              lte: record.period_to,
              ...(record.period_from ? { gte: record.period_from } : {}),
            },
          },
          data: { is_settled: false },
        });
      }

      await tx.payment_closings.update({
        where: { id: BigInt(id) },
        data: { is_reversed: true },
      });
    });

    revalidatePath("/payment-closings");
    revalidatePath(`/payment-closings/${id}`);
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : "取り消しに失敗しました。" };
  }
}
