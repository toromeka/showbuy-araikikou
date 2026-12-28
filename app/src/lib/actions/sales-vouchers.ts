"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { checkProductCodes } from "@/lib/product-validation";
import { roundByMethod } from "@/lib/tax";
import { withVoucherNoRetry } from "@/lib/voucher-number";
import { HANDWRITE_PRODUCT_CODE } from "@/lib/product-codes";
import { toHalfWidth } from "@/lib/halfwidth";

export type SalesVoucherLineInput = {
  product_code?: string | null;
  product_name: string;
  spec?: string | null;
  unit?: string | null;
  quantity: number;
  cost_price?: number | null;
  sale_price?: number | null;
  note?: string | null;
  note2?: string | null;
};

export type SalesVoucherInput = {
  customer_code: string;
  voucher_date: string; // YYYY-MM-DD
  staff_code?: string | null;
  is_cash_sale: boolean;
  remarks?: string | null;
  lines: SalesVoucherLineInput[];
};

export type SalesVoucherActionResult = { id?: string; error?: string };

function computeLines(
  lines: SalesVoucherLineInput[],
  taxRate: number,
  roundingMethod: number | null | undefined,
) {
  const validLines = lines.filter((l) => l.product_name?.trim() && Number(l.quantity) !== 0);
  let salesAmount = 0;
  let costAmount = 0;
  let taxAmountTotal = 0;

  const lineData = validLines.map((l, idx) => {
    const qty = Number(l.quantity) || 0;
    const salePrice = Number(l.sale_price) || 0;
    const costPrice = Number(l.cost_price) || 0;
    const saleAmount = Math.round(qty * salePrice * 100) / 100;
    const costAmt = Math.round(qty * costPrice * 100) / 100;
    const lineTax = roundByMethod(saleAmount * (taxRate / 100), roundingMethod);
    salesAmount += saleAmount;
    costAmount += costAmt;
    taxAmountTotal += lineTax;
    return {
      line_no: idx + 1,
      product_code: l.product_code || null,
      product_name: l.product_name.trim(),
      spec: l.spec || null,
      unit: l.unit || null,
      quantity: qty,
      cost_price: l.cost_price != null ? costPrice : null,
      cost_amount: costAmt,
      sale_price: l.sale_price != null ? salePrice : null,
      sale_amount: saleAmount,
      gross_profit: saleAmount - costAmt,
      tax_amount: lineTax,
      note: l.note || null,
      note2: l.note2 || null,
    };
  });

  return { lineData, salesAmount, costAmount, taxAmountTotal };
}

async function getEffectiveTaxRate(voucherDate: Date): Promise<number> {
  const row = await prisma.tax_rate_history.findFirst({
    where: { starts_on: { lte: voucherDate } },
    orderBy: { starts_on: "desc" },
  });
  return row ? Number(row.rate) : 10;
}

async function validateInput(input: SalesVoucherInput): Promise<string | null> {
  if (!input.customer_code) return "得意先を選択してください。";
  if (!input.voucher_date) return "伝票日付を入力してください。";
  const validLines = input.lines.filter((l) => l.product_name?.trim() && Number(l.quantity) !== 0);
  if (validLines.length === 0) return "明細を1行以上入力してください（商品名と数量が必要です）。";
  const customer = await prisma.customers.findUnique({ where: { code: input.customer_code } });
  if (!customer) return "指定された得意先が見つかりません。";
  // 担当者はコードを直接入力できるため、担当者マスタにあるか確かめる
  if (input.staff_code && !(await prisma.staff.findUnique({ where: { code: input.staff_code } }))) {
    return `担当者コード「${input.staff_code}」は担当者マスタにありません。`;
  }
  const productError = await checkProductCodes(input.lines);
  if (productError) return productError;
  return null;
}

export async function createSalesVoucher(input: SalesVoucherInput): Promise<SalesVoucherActionResult> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };
  const userId: string | null = session.user.id ?? null;

  const validationError = await validateInput(input);
  if (validationError) return { error: validationError };

  const customer = await prisma.customers.findUniqueOrThrow({ where: { code: input.customer_code } });
  const voucherDate = new Date(input.voucher_date);
  const taxRate = await getEffectiveTaxRate(voucherDate);
  const { lineData, salesAmount, costAmount, taxAmountTotal } = computeLines(
    input.lines,
    taxRate,
    customer.rounding_method,
  );

  try {
    const voucher = await withVoucherNoRetry("sales", (voucherNo) =>
      prisma.$transaction(async (tx) => {
        const created = await tx.sales_vouchers.create({
          data: {
            voucher_no: voucherNo,
            is_cash_sale: input.is_cash_sale,
            customer_code: input.customer_code,
            voucher_date: voucherDate,
            entered_on: new Date(),
            tax_rate: taxRate,
            staff_code: input.staff_code || null,
            remarks: input.remarks || null,
            sales_amount: salesAmount,
            cost_amount: costAmount,
            tax_amount: taxAmountTotal,
            gross_profit: salesAmount - costAmount,
            created_by: userId,
          },
        });

        await tx.sales_voucher_lines.createMany({
          data: lineData.map((l) => ({ ...l, voucher_id: created.id })),
        });

        return created;
      }),
    );

    revalidatePath("/sales-vouchers");
    return { id: voucher.id.toString() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "登録に失敗しました。" };
  }
}

export async function updateSalesVoucher(
  id: string,
  input: SalesVoucherInput,
): Promise<SalesVoucherActionResult> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };

  const existing = await prisma.sales_vouchers.findUnique({ where: { id: BigInt(id) } });
  if (!existing) return { error: "対象の伝票が見つかりません。" };
  if (existing.is_billed) return { error: "請求確定済みの伝票は編集できません。" };

  const validationError = await validateInput(input);
  if (validationError) return { error: validationError };

  const customer = await prisma.customers.findUniqueOrThrow({ where: { code: input.customer_code } });
  const voucherDate = new Date(input.voucher_date);
  const taxRate = await getEffectiveTaxRate(voucherDate);
  const { lineData, salesAmount, costAmount, taxAmountTotal } = computeLines(
    input.lines,
    taxRate,
    customer.rounding_method,
  );

  try {
    await prisma.$transaction(async (tx) => {
      // 直前のfindUniqueによるis_billedチェックとこの更新の間に、別端末での請求更新が
      // 割り込む可能性がある（TOCTOU）。where句にis_billed: falseを含めることで、
      // 「未請求であること」の確認と更新を1つの原子的なSQL文にまとめ、競合を防ぐ。
      const updateResult = await tx.sales_vouchers.updateMany({
        where: { id: BigInt(id), is_billed: false },
        data: {
          is_cash_sale: input.is_cash_sale,
          customer_code: input.customer_code,
          voucher_date: voucherDate,
          tax_rate: taxRate,
          staff_code: input.staff_code || null,
          remarks: input.remarks || null,
          sales_amount: salesAmount,
          cost_amount: costAmount,
          tax_amount: taxAmountTotal,
          gross_profit: salesAmount - costAmount,
          updated_at: new Date(),
        },
      });
      if (updateResult.count === 0) {
        throw new Error("請求確定済みの伝票は編集できません（他の端末で先に請求更新された可能性があります）。");
      }
      await tx.sales_voucher_lines.deleteMany({ where: { voucher_id: BigInt(id) } });
      await tx.sales_voucher_lines.createMany({
        data: lineData.map((l) => ({ ...l, voucher_id: BigInt(id) })),
      });
    });

    revalidatePath("/sales-vouchers");
    revalidatePath(`/sales-vouchers/${id}`);
    return { id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "更新に失敗しました。" };
  }
}

export async function deleteSalesVoucher(id: string): Promise<{ error?: string }> {
  const existing = await prisma.sales_vouchers.findUnique({ where: { id: BigInt(id) } });
  if (!existing) return { error: "対象の伝票が見つかりません。" };

  // findUniqueでの事前チェックと削除の間に別端末が請求更新を実行する可能性があるため、
  // 削除自体もis_billed: falseを条件に含めて原子的に行う（TOCTOU対策）。
  const result = await prisma.sales_vouchers.deleteMany({ where: { id: BigInt(id), is_billed: false } });
  if (result.count === 0) {
    return { error: "請求確定済みの伝票は削除できません（他の端末で先に請求更新された可能性があります）。" };
  }
  revalidatePath("/sales-vouchers");
  return {};
}

export type ProductSearchResult = {
  code: string;
  name: string;
  spec: string | null;
  unit_code: string | null;
  sale_price_1: string | null;
  standard_cost: string | null;
};

export async function searchProducts(query: string): Promise<ProductSearchResult[]> {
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
    select: { code: true, name: true, spec: true, unit_code: true, sale_price_1: true, standard_cost: true },
  });

  return products.map((p) => ({
    code: p.code,
    name: p.name,
    spec: p.spec,
    unit_code: p.unit_code,
    sale_price_1: p.sale_price_1 != null ? p.sale_price_1.toString() : null,
    standard_cost: p.standard_cost != null ? p.standard_cost.toString() : null,
  }));
}

// 明細の商品コード欄に直接入力されたコードから商品を引く（有効な商品のみ・完全一致）。
// 売上・仕入・見積の各伝票の明細入力で共通に使う。
export async function findProductByCode(code: string): Promise<ProductSearchResult | null> {
  const c = toHalfWidth(code).trim();
  if (c.length === 0) return null;
  const p = await prisma.products.findFirst({
    where: { code: c, is_active: true },
    select: { code: true, name: true, spec: true, unit_code: true, sale_price_1: true, standard_cost: true },
  });
  if (!p) return null;
  return {
    code: p.code,
    name: p.name,
    spec: p.spec,
    unit_code: p.unit_code,
    sale_price_1: p.sale_price_1 != null ? p.sale_price_1.toString() : null,
    standard_cost: p.standard_cost != null ? p.standard_cost.toString() : null,
  };
}

// 売上伝票の明細の単価の欄でF8: その得意先にその商品を売った履歴（新しい順）。
// 手打ち用コード（1）の明細は、品名が同じものを探す。
export type SalesPriceHistoryRow = {
  key: string;
  voucher_id: string;
  voucher_no: string;
  voucher_date: string;
  product_name: string;
  spec: string | null;
  quantity: string;
  unit: string | null;
  sale_price: string | null;
  cost_price: string | null;
  note: string;
};

export async function searchSalesPriceHistory(
  customerCode: string,
  productCode: string,
  productName: string,
): Promise<SalesPriceHistoryRow[]> {
  const session = await auth();
  if (!session?.user) return [];
  const customer = customerCode.trim();
  const code = productCode.trim();
  const name = productName.trim();
  if (!customer || (!code && !name)) return [];
  const productWhere =
    code && code !== HANDWRITE_PRODUCT_CODE
      ? { product_code: code }
      : code === HANDWRITE_PRODUCT_CODE
        ? { product_code: code, product_name: name }
        : { product_name: name };
  const lines = await prisma.sales_voucher_lines.findMany({
    where: { ...productWhere, sales_vouchers: { customer_code: customer } },
    orderBy: [{ sales_vouchers: { voucher_date: "desc" } }, { sales_vouchers: { voucher_no: "desc" } }, { line_no: "asc" }],
    take: 50,
    select: {
      id: true,
      product_name: true,
      spec: true,
      quantity: true,
      unit: true,
      sale_price: true,
      cost_price: true,
      note: true,
      note2: true,
      sales_vouchers: { select: { id: true, voucher_no: true, voucher_date: true } },
    },
  });
  return lines.map((l) => ({
    key: l.id.toString(),
    voucher_id: l.sales_vouchers.id.toString(),
    voucher_no: l.sales_vouchers.voucher_no,
    voucher_date: l.sales_vouchers.voucher_date.toISOString().slice(0, 10),
    product_name: l.product_name,
    spec: l.spec,
    quantity: l.quantity.toString(),
    unit: l.unit,
    sale_price: l.sale_price != null ? l.sale_price.toString() : null,
    cost_price: l.cost_price != null ? l.cost_price.toString() : null,
    note: [l.note, l.note2].filter(Boolean).join(" "),
  }));
}

// 売上伝票の入力画面の「見積書から反映」: 見積書番号から、見積書の得意先と明細を取り出す。
// 番号は、そのままの番号か、数字だけなら6桁に0を補った番号で探す（例: 123 → 000123）。
export type QuotationForSales = {
  voucher_no: string;
  quotation_date: string;
  customer_code: string;
  customer_name: string;
  project_name: string;
  lines: {
    level: number;
    product_code: string | null;
    product_name: string;
    spec: string | null;
    unit: string | null;
    quantity: string | null;
    cost_price: string | null;
    quote_price: string | null;
  }[];
};

export async function getQuotationForSales(no: string): Promise<{ quotation?: QuotationForSales; error?: string }> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };
  const q = toHalfWidth(no).trim();
  if (!q) return { error: "見積書番号を入力してください。" };
  const candidates = /^\d+$/.test(q) && q.length < 6 ? [q, q.padStart(6, "0")] : [q];
  const quotation = await prisma.quotations.findFirst({
    where: { voucher_no: { in: candidates } },
    include: {
      customers: { select: { name1: true } },
      quotation_lines: { orderBy: { line_no: "asc" } },
    },
  });
  if (!quotation) return { error: `見積書番号「${q}」の見積書が見つかりません。` };
  return {
    quotation: {
      voucher_no: quotation.voucher_no,
      quotation_date: quotation.quotation_date.toISOString().slice(0, 10),
      customer_code: quotation.customer_code,
      customer_name: quotation.customers.name1,
      project_name: [quotation.project_name1, quotation.project_name2].filter(Boolean).join(" "),
      lines: quotation.quotation_lines.map((l) => ({
        level: l.level,
        product_code: l.product_code,
        product_name: l.product_name ?? "",
        spec: l.spec,
        unit: l.unit,
        quantity: l.quantity != null ? l.quantity.toString() : null,
        cost_price: l.cost_price != null ? l.cost_price.toString() : null,
        quote_price: l.quote_price != null ? l.quote_price.toString() : null,
      })),
    },
  };
}
