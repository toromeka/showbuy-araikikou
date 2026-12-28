import { prisma } from "@/lib/prisma";
import {
  SavedVoucherNotice,
  readSavedParams,
  type NewVoucherSearchParams,
} from "@/components/SavedVoucherNotice";
import { getCurrentUser } from "@/lib/current-user";
import { SalesVoucherForm } from "../SalesVoucherForm";

export default async function NewSalesVoucherPage({
  searchParams,
}: {
  searchParams: Promise<NewVoucherSearchParams>;
}) {
  // 保存した直後（?saved=…）は、保存した伝票のお知らせを出し、伝票日付を引き継ぐ
  const saved = readSavedParams(await searchParams);
  const v = saved.savedId
    ? await prisma.sales_vouchers.findUnique({
        where: { id: BigInt(saved.savedId) },
        include: { customers: { select: { name1: true } } },
      })
    : null;
  const [me, customers, staffOptions, taxRateRows] = await Promise.all([
    getCurrentUser(),
    prisma.customers.findMany({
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
        売上伝票 - 新規登録
      </h1>
      {v && (
        <SavedVoucherNotice
          label="売上伝票"
          voucherNo={v.voucher_no}
          partner={v.customers.name1}
          amount={Number(v.sales_amount) + Number(v.tax_amount)}
          href={`/sales-vouchers/${v.id}`}
          print={{
            docType: "delivery_note",
            targetId: v.id.toString(),
            previewHref: `/sales-vouchers/${v.id}/print`,
            initialJob: saved.initialJob,
            initialError: saved.initialError,
          }}
        />
      )}
      {/* 担当者は、ログインしているユーザーに紐付いた担当者（ユーザー管理で設定）を最初から入れておく */}
      <SalesVoucherForm
        key={saved.savedId ?? "new"}
        initialVoucherDate={saved.date}
        mode="create"
        customers={customers}
        staffOptions={staffOptions}
        taxRates={taxRates}
        initialStaffCode={
          staffOptions.some((s) => s.code === me?.staffCode)
            ? me?.staffCode
            : null
        }
      />
    </div>
  );
}
