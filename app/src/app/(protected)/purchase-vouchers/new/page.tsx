import { prisma } from "@/lib/prisma";
import {
  SavedVoucherNotice,
  readSavedParams,
  type NewVoucherSearchParams,
} from "@/components/SavedVoucherNotice";
import { PurchaseVoucherForm } from "../PurchaseVoucherForm";

export default async function NewPurchaseVoucherPage({
  searchParams,
}: {
  searchParams: Promise<NewVoucherSearchParams>;
}) {
  // 保存した直後（?saved=…）は、保存した伝票のお知らせを出し、伝票日付を引き継ぐ
  const saved = readSavedParams(await searchParams);
  const v = saved.savedId
    ? await prisma.purchase_vouchers.findUnique({
        where: { id: BigInt(saved.savedId) },
        include: { suppliers: { select: { name1: true } } },
      })
    : null;
  const [suppliers, staffOptions, taxRateRows] = await Promise.all([
    prisma.suppliers.findMany({
      where: { is_active: true },
      orderBy: { code: "asc" },
      select: {
        code: true,
        name1: true,
        staff_code: true,
        rounding_method: true,
      },
    }),
    prisma.staff.findMany({
      where: { is_active: true },
      orderBy: { code: "asc" },
    }),
    prisma.tax_rate_history.findMany({ orderBy: { starts_on: "asc" } }),
  ]);

  const taxRates = taxRateRows.map((t) => ({
    starts_on: t.starts_on.toISOString().slice(0, 10),
    rate: t.rate.toString(),
  }));

  return (
    <div>
      <h1 className="mb-6 text-lg font-bold text-slate-800">
        仕入伝票 - 新規登録
      </h1>
      {v && (
        <SavedVoucherNotice
          label="仕入伝票"
          voucherNo={v.voucher_no}
          partner={v.suppliers.name1}
          amount={Number(v.total_amount)}
          href={`/purchase-vouchers/${v.id}`}
        />
      )}
      <PurchaseVoucherForm
        key={saved.savedId ?? "new"}
        initialVoucherDate={saved.date}
        mode="create"
        suppliers={suppliers}
        staffOptions={staffOptions}
        taxRates={taxRates}
      />
    </div>
  );
}
