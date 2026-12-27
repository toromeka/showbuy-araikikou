import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { checkProductCodes } from "@/lib/product-validation";
import { roundByMethod } from "@/lib/tax";
import { withVoucherNoRetry } from "@/lib/voucher-number";

// 仕入伝票の金額計算・入力チェック・新規登録。
// 仕入伝票の入力画面（src/lib/actions/purchase-vouchers.ts）と、スキャンした仕入伝票の取り込み
// （src/lib/actions/scan-import.ts）の両方で同じ処理を使うため、ここにまとめている。

export type PurchaseVoucherLineInput = {
  product_code?: string | null;
  product_name: string;
  spec?: string | null;
  unit?: string | null;
  category?: string | null;
  quantity: number;
  cost_price?: number | null;
  note?: string | null;
};

export type PurchaseVoucherInput = {
  supplier_code: string;
  voucher_date: string; // YYYY-MM-DD
  staff_code?: string | null;
  remarks?: string | null;
  lines: PurchaseVoucherLineInput[];
};

type TxClient = Prisma.TransactionClient;

export function computePurchaseLines(
  lines: PurchaseVoucherLineInput[],
  taxRate: number,
  roundingMethod: number | null | undefined,
) {
  const validLines = lines.filter((l) => l.product_name?.trim() && Number(l.quantity) !== 0);
  let subtotalAmount = 0;

  const lineData = validLines.map((l, idx) => {
    const qty = Number(l.quantity) || 0;
    const costPrice = Number(l.cost_price) || 0;
    const costAmount = Math.round(qty * costPrice * 100) / 100;
    subtotalAmount += costAmount;
    return {
      line_no: idx + 1,
      category: l.category || null,
      product_code: l.product_code || null,
      product_name: l.product_name.trim(),
      spec: l.spec || null,
      unit: l.unit || null,
      quantity: qty,
      cost_price: l.cost_price != null ? costPrice : null,
      cost_amount: costAmount,
      note: l.note || null,
    };
  });

  const taxAmount = roundByMethod(subtotalAmount * (taxRate / 100), roundingMethod);
  return { lineData, subtotalAmount, taxAmount, totalAmount: subtotalAmount + taxAmount };
}

export async function getEffectiveTaxRate(voucherDate: Date): Promise<number> {
  const row = await prisma.tax_rate_history.findFirst({
    where: { starts_on: { lte: voucherDate } },
    orderBy: { starts_on: "desc" },
  });
  return row ? Number(row.rate) : 10;
}

export async function validatePurchaseInput(input: PurchaseVoucherInput): Promise<string | null> {
  if (!input.supplier_code) return "仕入先を選択してください。";
  if (!input.voucher_date) return "伝票日付を入力してください。";
  const validLines = input.lines.filter((l) => l.product_name?.trim() && Number(l.quantity) !== 0);
  if (validLines.length === 0) return "明細を1行以上入力してください（商品名と数量が必要です）。";
  const supplier = await prisma.suppliers.findUnique({ where: { code: input.supplier_code } });
  if (!supplier) return "指定された仕入先が見つかりません。";
  const productError = await checkProductCodes(input.lines);
  if (productError) return productError;
  return null;
}

/**
 * 仕入伝票を新規登録し、登録した伝票のIDを返す（入力チェックは呼び出し側で validatePurchaseInput を済ませておく）。
 * afterCreate を渡すと、伝票の登録と同じトランザクションの中で呼ぶ（スキャン取り込みの下書きを「登録済み」にするなど）。
 * afterCreate が例外を投げた場合は、伝票の登録も取り消される。
 */
export async function insertPurchaseVoucher(
  input: PurchaseVoucherInput,
  userId: string | null,
  afterCreate?: (tx: TxClient, voucherId: bigint) => Promise<void>,
  // スキャンした伝票から登録する場合の取込番号・先方の伝票番号
  scan?: { scan_import_no: string; supplier_voucher_no: string | null },
): Promise<bigint> {
  const supplier = await prisma.suppliers.findUniqueOrThrow({ where: { code: input.supplier_code } });
  const voucherDate = new Date(input.voucher_date);
  const taxRate = await getEffectiveTaxRate(voucherDate);
  const { lineData, subtotalAmount, taxAmount, totalAmount } = computePurchaseLines(
    input.lines,
    taxRate,
    supplier.rounding_method,
  );

  const voucher = await withVoucherNoRetry("purchase", (voucherNo) =>
    prisma.$transaction(async (tx) => {
      const created = await tx.purchase_vouchers.create({
        data: {
          voucher_no: voucherNo,
          supplier_code: input.supplier_code,
          voucher_date: voucherDate,
          tax_rate: taxRate,
          staff_code: input.staff_code || null,
          remarks: input.remarks || null,
          subtotal_amount: subtotalAmount,
          tax_amount: taxAmount,
          total_amount: totalAmount,
          created_by: userId,
          scan_import_no: scan?.scan_import_no ?? null,
          supplier_voucher_no: scan?.supplier_voucher_no ?? null,
        },
      });

      await tx.purchase_voucher_lines.createMany({
        data: lineData.map((l) => ({ ...l, voucher_id: created.id })),
      });

      if (afterCreate) await afterCreate(tx, created.id);
      return created;
    }),
  );
  return voucher.id;
}
