import { prisma } from "@/lib/prisma";
import {
  SavedVoucherNotice,
  readSavedParams,
  type NewVoucherSearchParams,
} from "@/components/SavedVoucherNotice";
import { PaymentVoucherForm } from "../PaymentVoucherForm";

export default async function NewPaymentVoucherPage({
  searchParams,
}: {
  searchParams: Promise<NewVoucherSearchParams>;
}) {
  // 保存した直後（?saved=…）は、保存した伝票のお知らせを出し、伝票日付を引き継ぐ
  const saved = readSavedParams(await searchParams);
  const v = saved.savedId
    ? await prisma.payment_vouchers.findUnique({
        where: { id: BigInt(saved.savedId) },
        include: { suppliers: { select: { name1: true } } },
      })
    : null;
  const [suppliers, banks] = await Promise.all([
    prisma.suppliers.findMany({
      where: { is_active: true },
      orderBy: { code: "asc" },
      select: { code: true, name1: true },
    }),
    prisma.banks.findMany({
      orderBy: { code: "asc" },
      select: { code: true, name: true },
    }),
  ]);

  return (
    <div>
      <h1 className="mb-6 text-lg font-bold text-slate-800">
        支払伝票 - 新規登録
      </h1>
      {v && (
        <SavedVoucherNotice
          label="支払伝票"
          voucherNo={v.voucher_no}
          partner={v.suppliers.name1}
          amount={Number(v.subtotal_amount)}
          href={`/payment-vouchers/${v.id}`}
        />
      )}
      <PaymentVoucherForm
        key={saved.savedId ?? "new"}
        initialVoucherDate={saved.date}
        mode="create"
        suppliers={suppliers}
        banks={banks}
      />
    </div>
  );
}
