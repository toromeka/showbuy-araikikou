import { prisma } from "@/lib/prisma";
import {
  SavedVoucherNotice,
  readSavedParams,
  type NewVoucherSearchParams,
} from "@/components/SavedVoucherNotice";
import { ReceiptVoucherForm } from "../ReceiptVoucherForm";

export default async function NewReceiptVoucherPage({
  searchParams,
}: {
  searchParams: Promise<NewVoucherSearchParams>;
}) {
  // 保存した直後（?saved=…）は、保存した伝票のお知らせを出し、伝票日付を引き継ぐ
  const saved = readSavedParams(await searchParams);
  const v = saved.savedId
    ? await prisma.receipt_vouchers.findUnique({
        where: { id: BigInt(saved.savedId) },
        include: { customers: { select: { name1: true } } },
      })
    : null;
  const [customers, banks] = await Promise.all([
    prisma.customers.findMany({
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
        入金伝票 - 新規登録
      </h1>
      {v && (
        <SavedVoucherNotice
          label="入金伝票"
          voucherNo={v.voucher_no}
          partner={v.customers.name1}
          amount={Number(v.subtotal_amount)}
          href={`/receipt-vouchers/${v.id}`}
        />
      )}
      <ReceiptVoucherForm
        key={saved.savedId ?? "new"}
        initialVoucherDate={saved.date}
        mode="create"
        customers={customers}
        banks={banks}
      />
    </div>
  );
}
