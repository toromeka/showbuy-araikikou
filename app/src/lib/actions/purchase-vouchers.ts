"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { HANDWRITE_PRODUCT_CODE } from "@/lib/product-codes";
import type { PriceHistoryItem } from "@/components/PriceHistoryDialog";
import {
  computePurchaseLines,
  getEffectiveTaxRate,
  insertPurchaseVoucher,
  validatePurchaseInput,
  type PurchaseVoucherInput,
} from "@/lib/purchase-voucher-save";

export type { PurchaseVoucherInput, PurchaseVoucherLineInput } from "@/lib/purchase-voucher-save";

export type PurchaseVoucherActionResult = { id?: string; error?: string };

export async function createPurchaseVoucher(
  input: PurchaseVoucherInput,
): Promise<PurchaseVoucherActionResult> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };
  const userId: string | null = session.user.id ?? null;

  const validationError = await validatePurchaseInput(input);
  if (validationError) return { error: validationError };

  try {
    const id = await insertPurchaseVoucher(input, userId);
    revalidatePath("/purchase-vouchers");
    return { id: id.toString() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "登録に失敗しました。" };
  }
}

export async function updatePurchaseVoucher(
  id: string,
  input: PurchaseVoucherInput,
): Promise<PurchaseVoucherActionResult> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };

  const existing = await prisma.purchase_vouchers.findUnique({ where: { id: BigInt(id) } });
  if (!existing) return { error: "対象の伝票が見つかりません。" };
  if (existing.is_settled) return { error: "支払更新済みの伝票は編集できません。" };

  const validationError = await validatePurchaseInput(input);
  if (validationError) return { error: validationError };

  const supplier = await prisma.suppliers.findUniqueOrThrow({ where: { code: input.supplier_code } });
  const voucherDate = new Date(input.voucher_date);
  const taxRate = await getEffectiveTaxRate(voucherDate);
  const { lineData, subtotalAmount, taxAmount, totalAmount } = computePurchaseLines(
    input.lines,
    taxRate,
    supplier.rounding_method,
  );

  try {
    await prisma.$transaction(async (tx) => {
      // 直前のfindUniqueによるis_settledチェックとこの更新の間に、別端末での仕入支払更新が
      // 割り込む可能性がある（TOCTOU）。where句にis_settled: falseを含めることで、
      // 「未払であること」の確認と更新を1つの原子的なSQL文にまとめ、競合を防ぐ。
      const updateResult = await tx.purchase_vouchers.updateMany({
        where: { id: BigInt(id), is_settled: false },
        data: {
          supplier_code: input.supplier_code,
          voucher_date: voucherDate,
          tax_rate: taxRate,
          staff_code: input.staff_code || null,
          remarks: input.remarks || null,
          subtotal_amount: subtotalAmount,
          tax_amount: taxAmount,
          total_amount: totalAmount,
          updated_at: new Date(),
        },
      });
      if (updateResult.count === 0) {
        throw new Error("支払更新済みの伝票は編集できません（他の端末で先に仕入支払更新された可能性があります）。");
      }
      await tx.purchase_voucher_lines.deleteMany({ where: { voucher_id: BigInt(id) } });
      await tx.purchase_voucher_lines.createMany({
        data: lineData.map((l) => ({ ...l, voucher_id: BigInt(id) })),
      });
    });

    revalidatePath("/purchase-vouchers");
    revalidatePath(`/purchase-vouchers/${id}`);
    return { id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "更新に失敗しました。" };
  }
}

export async function deletePurchaseVoucher(id: string): Promise<{ error?: string }> {
  const existing = await prisma.purchase_vouchers.findUnique({ where: { id: BigInt(id) } });
  if (!existing) return { error: "対象の伝票が見つかりません。" };

  // findUniqueでの事前チェックと削除の間に別端末が仕入支払更新を実行する可能性があるため、
  // 削除自体もis_settled: falseを条件に含めて原子的に行う（TOCTOU対策）。
  const result = await prisma.purchase_vouchers.deleteMany({ where: { id: BigInt(id), is_settled: false } });
  if (result.count === 0) {
    return { error: "支払更新済みの伝票は削除できません（他の端末で先に仕入支払更新された可能性があります）。" };
  }
  revalidatePath("/purchase-vouchers");
  return {};
}

export type PurchaseProductSearchResult = {
  code: string;
  name: string;
  spec: string | null;
  unit_code: string | null;
  standard_cost: string | null;
};

export async function searchPurchaseProducts(query: string): Promise<PurchaseProductSearchResult[]> {
  const q = query.trim();
  if (q.length === 0) return [];

  const products = await prisma.products.findMany({
    where: {
      is_active: true,
      OR: [
        { code: { contains: q, mode: "insensitive" } },
        { name: { contains: q, mode: "insensitive" } },
        { kana: { contains: q, mode: "insensitive" } },
      ],
    },
    orderBy: { code: "asc" },
    take: 200,
    select: { code: true, name: true, spec: true, unit_code: true, standard_cost: true },
  });

  return products.map((p) => ({
    code: p.code,
    name: p.name,
    spec: p.spec,
    unit_code: p.unit_code,
    standard_cost: p.standard_cost != null ? p.standard_cost.toString() : null,
  }));
}

// 仕入単価の欄でF8: この商品を仕入れた履歴（仕入伝票の明細）。新しい順に最大50件。
// supplierCode を渡すとその仕入先からの仕入だけ（仕入伝票）、渡さなければ全仕入先（売上伝票）。
// 手書き商品（コード "1"）は商品名も一致するものだけ。
export async function searchPurchasePriceHistory(
  supplierCode: string | null,
  productCode: string,
  productName: string,
): Promise<{ rows?: PriceHistoryItem[]; message?: string }> {
  const session = await auth();
  if (!session?.user) return { message: "ログインしてください。" };
  const supplier = supplierCode?.trim() ?? null;
  const code = productCode.trim();
  const name = productName.trim();
  if (supplierCode !== null && !supplier) return { message: "先に仕入先を入力してください。" };
  if (!code && !name) return { message: "先に商品を入力してください。" };
  const productWhere =
    code && code !== HANDWRITE_PRODUCT_CODE
      ? { product_code: code }
      : code === HANDWRITE_PRODUCT_CODE
        ? { product_code: code, product_name: name }
        : { product_name: name };
  const lines = await prisma.purchase_voucher_lines.findMany({
    where: { ...productWhere, ...(supplier ? { purchase_vouchers: { supplier_code: supplier } } : {}) },
    orderBy: [{ purchase_vouchers: { voucher_date: "desc" } }, { purchase_vouchers: { voucher_no: "desc" } }, { line_no: "asc" }],
    take: 50,
    select: {
      id: true,
      product_name: true,
      spec: true,
      quantity: true,
      unit: true,
      cost_price: true,
      note: true,
      purchase_vouchers: { select: { voucher_no: true, voucher_date: true, suppliers: { select: { name1: true } } } },
    },
  });
  return {
    rows: lines.map((l) => ({
      key: l.id.toString(),
      voucher_no: l.purchase_vouchers.voucher_no,
      voucher_date: l.purchase_vouchers.voucher_date.toISOString().slice(0, 10),
      partner: l.purchase_vouchers.suppliers.name1,
      product_name: l.product_name,
      spec: l.spec,
      quantity: l.quantity.toString(),
      unit: l.unit,
      price: l.cost_price != null ? l.cost_price.toString() : null,
      note: l.note ?? "",
    })),
  };
}
