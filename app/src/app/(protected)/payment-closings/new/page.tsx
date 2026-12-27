import { ClosingBatchForm } from "@/components/ClosingBatchForm";
import { todayInJapan } from "@/lib/closing-date";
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
  return (
    <div className="space-y-8">
      <div>
        <h1 className="mb-6 text-lg font-bold text-slate-800">仕入支払更新 - 新規実行</h1>
        <NewPaymentClosingForm />
      </div>
      <ClosingBatchForm kind="payment" defaultFrom={from} defaultTo={to} />
    </div>
  );
}
