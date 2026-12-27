import { ClosingBatchForm } from "@/components/ClosingBatchForm";
import { todayInJapan } from "@/lib/closing-date";
import { getCurrentUser, isAdmin } from "@/lib/current-user";
import { PaymentStartDateForm } from "../PaymentStartDateForm";
import { countOrphanSettledPurchases } from "@/lib/payment-repair";
import { prisma } from "@/lib/prisma";
import { NewPaymentClosingForm } from "../NewPaymentClosingForm";

export const dynamic = "force-dynamic";

// まとめて実行の開始の月は、最後に締めた締め日の翌月（まだ締めていなければ今月）
async function defaultMonths() {
  const t = todayInJapan();
  const thisMonth = `${t.y}-${String(t.m).padStart(2, "0")}`;
  const last = await prisma.payment_closings.findFirst({ where: { is_reversed: false }, orderBy: { as_of_date: "desc" }, select: { as_of_date: true } });
  if (!last) return { from: thisMonth, to: thisMonth };
  const d = last.as_of_date;
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  const from = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}`;
  return { from: from > thisMonth ? thisMonth : from, to: thisMonth };
}

export default async function NewPaymentClosingPage() {
  const { from, to } = await defaultMonths();
  const settings = await prisma.company_settings.findUnique({ where: { id: 1 }, select: { payment_start_date: true } });
  const start = settings?.payment_start_date ?? null;
  const before = start
    ? await prisma.payment_vouchers.aggregate({ where: { voucher_date: { lt: start } }, _count: { _all: true }, _sum: { subtotal_amount: true } })
    : null;
  const canEdit = isAdmin(await getCurrentUser());
  const orphan = start ? await countOrphanSettledPurchases(start) : null;
  return (
    <div className="space-y-8">
      <div>
        <h1 className="mb-6 text-lg font-bold text-slate-800">仕入支払更新 - 新規実行</h1>
        <NewPaymentClosingForm />
      </div>
      <PaymentStartDateForm
        current={start ? start.toISOString().slice(0, 10) : ""}
        canEdit={canEdit}
        before={before ? { count: before._count._all, total: Number(before._sum.subtotal_amount ?? 0) } : null}
        orphan={orphan}
      />
      <ClosingBatchForm kind="payment" defaultFrom={from} defaultTo={to} />
    </div>
  );
}
