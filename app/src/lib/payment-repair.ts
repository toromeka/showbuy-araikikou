import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";

// データ移行で「支払更新済み」にした仕入伝票（仕入支払更新の実績が無いのに支払更新済みのもの）の条件。
// 集計開始日以降の日付で、取り消されていない仕入支払更新のどの期間にも入っていない、支払更新済みの仕入伝票（別名 pv）。
// 未払に戻す処理は src/lib/actions/payment-closings.ts の unsettleOrphanPurchases
export function orphanSettledWhere(start: Date) {
  return Prisma.sql`
    pv.is_settled AND pv.voucher_date >= ${start}
    AND NOT EXISTS (
      SELECT 1 FROM payment_records r JOIN payment_closings c ON c.id = r.closing_id
       WHERE NOT c.is_reversed AND r.supplier_code = pv.supplier_code
         AND pv.voucher_date <= r.period_to AND (r.period_from IS NULL OR pv.voucher_date >= r.period_from)
    )`;
}

export async function countOrphanSettledPurchases(start: Date): Promise<{ count: number; total: number; from: string | null; to: string | null }> {
  const rows = await prisma.$queryRaw<{ count: bigint; total: unknown; from: Date | null; to: Date | null }[]>`
    SELECT count(*) AS count, coalesce(sum(pv.subtotal_amount), 0) AS total, min(pv.voucher_date) AS "from", max(pv.voucher_date) AS "to"
      FROM purchase_vouchers pv WHERE ${orphanSettledWhere(start)}`;
  const r = rows[0];
  return {
    count: Number(r?.count ?? 0),
    total: Number(r?.total ?? 0),
    from: r?.from ? r.from.toISOString().slice(0, 10) : null,
    to: r?.to ? r.to.toISOString().slice(0, 10) : null,
  };
}

