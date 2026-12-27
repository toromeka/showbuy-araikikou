"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { checkProductCodes } from "@/lib/product-validation";
import { withVoucherNoRetry } from "@/lib/voucher-number";

export type QuotationLineInput = {
  level: number; // 0=明細行, 1以上=見出し行（階層タイプの場合のみ有効）
  product_code?: string | null;
  product_name: string;
  spec?: string | null;
  unit?: string | null;
  quantity?: number | null;
  cost_price?: number | null;
  quote_price?: number | null;
};

export type QuotationInput = {
  customer_code: string;
  staff_code?: string | null;
  quotation_date: string; // YYYY-MM-DD
  reference_no?: string | null;
  sub_no?: string | null;
  counterpart_staff?: string | null;
  project_name1?: string | null;
  project_name2?: string | null;
  delivery_terms?: string | null;
  delivery_place?: string | null;
  freight_terms?: string | null;
  payment_terms?: string | null;
  valid_until_text?: string | null;
  remarks?: string | null;
  is_hierarchical: boolean;
  tax_calculated: boolean;
  lines: QuotationLineInput[];
};

export type QuotationActionResult = { id?: string; error?: string };

const num = (v: number | null | undefined): number | null =>
  v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v);

// 明細の行を保存する形にする。
// 見本の御見積書と同じく、行には「商品の行」「注記の行（数量も単価も無い、文字だけの行）」「空行」「見出しの行（階層タイプ）」がある。
// 途中の空行は印刷でも1行空けるため残し、最後の入力行より後ろの空行だけを捨てる。
// 金額は数量と単価の両方が入っている行だけ計算し、注記・空行・見出しは集計に含めない。
function computeLines(lines: QuotationLineInput[], isHierarchical: boolean) {
  const isEmpty = (l: QuotationLineInput) =>
    !l.product_name?.trim() && !l.spec?.trim() && !l.product_code?.trim() && num(l.quantity) == null && num(l.quote_price) == null;
  let last = lines.length - 1;
  while (last >= 0 && isEmpty(lines[last])) last--;
  const kept = lines.slice(0, last + 1);

  let quoteAmount = 0;
  let costAmount = 0;

  const lineData = kept.map((l, idx) => {
    const base = {
      line_no: idx + 1,
      product_code: null as string | null,
      product_name: l.product_name?.trim() || null,
      spec: null as string | null,
      unit: null as string | null,
      quantity: null as number | null,
      cost_price: null as number | null,
      cost_amount: null as number | null,
      quote_price: null as number | null,
      quote_amount: null as number | null,
      gross_profit: null as number | null,
    };
    const level = isHierarchical ? Math.max(0, Number(l.level) || 0) : 0;
    if (level > 0) return { ...base, level };

    const qty = num(l.quantity);
    const quotePrice = num(l.quote_price);
    const costPrice = num(l.cost_price);
    const common = {
      ...base,
      level: 0,
      product_code: l.product_code?.trim() || null,
      spec: l.spec?.trim() || null,
      unit: l.unit?.trim() || null,
    };
    // 注記・空行（数量も単価も無い行）は文字だけを持つ
    if (qty == null && quotePrice == null) return common;

    const q = qty ?? 0;
    const quoteAmt = quotePrice != null ? Math.round(q * quotePrice * 100) / 100 : null;
    const costAmt = costPrice != null ? Math.round(q * costPrice * 100) / 100 : null;
    quoteAmount += quoteAmt ?? 0;
    costAmount += costAmt ?? 0;
    return {
      ...common,
      quantity: q,
      cost_price: costPrice,
      cost_amount: costAmt,
      quote_price: quotePrice,
      quote_amount: quoteAmt,
      gross_profit: quoteAmt != null ? quoteAmt - (costAmt ?? 0) : null,
    };
  });

  return { lineData, quoteAmount, costAmount, grossProfit: quoteAmount - costAmount };
}

async function validateInput(input: QuotationInput): Promise<string | null> {
  if (!input.customer_code) return "得意先を選択してください。";
  if (!input.quotation_date) return "見積日を入力してください。";
  const namedLines = input.lines.filter((l) => l.product_name?.trim() || l.spec?.trim());
  if (namedLines.length === 0) return "明細を1行以上入力してください（品名が必要です）。";
  for (const [i, l] of input.lines.entries()) {
    if (input.is_hierarchical && Number(l.level) > 0) continue;
    if (num(l.quote_price) != null && num(l.quantity) == null) return `${i + 1}行目: 単価が入っているので、数量も入力してください。`;
    if ((num(l.quantity) != null || num(l.quote_price) != null) && !l.product_name?.trim())
      return `${i + 1}行目: 品名を入力してください。`;
  }
  const customer = await prisma.customers.findUnique({ where: { code: input.customer_code } });
  if (!customer) return "指定された得意先が見つかりません。";
  const productError = await checkProductCodes(input.lines);
  if (productError) return productError;
  return null;
}

export async function createQuotation(input: QuotationInput): Promise<QuotationActionResult> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };
  const userId: string | null = session.user.id ?? null;

  const validationError = await validateInput(input);
  if (validationError) return { error: validationError };

  const quotationDate = new Date(input.quotation_date);
  const { lineData, quoteAmount, costAmount, grossProfit } = computeLines(
    input.lines,
    input.is_hierarchical,
  );

  try {
    const quotation = await withVoucherNoRetry("quotation", (voucherNo) =>
      prisma.$transaction(async (tx) => {
        const created = await tx.quotations.create({
          data: {
            voucher_no: voucherNo,
            reference_no: input.reference_no || null,
            customer_code: input.customer_code,
            staff_code: input.staff_code || null,
            sub_no: input.sub_no || null,
            quotation_date: quotationDate,
            counterpart_staff: input.counterpart_staff || null,
            project_name1: input.project_name1 || null,
            project_name2: input.project_name2 || null,
            delivery_terms: input.delivery_terms || null,
            delivery_place: input.delivery_place || null,
            freight_terms: input.freight_terms || null,
            payment_terms: input.payment_terms || null,
            valid_until_text: input.valid_until_text || null,
            remarks: input.remarks || null,
            is_hierarchical: input.is_hierarchical,
            tax_calculated: input.tax_calculated,
            quote_amount: quoteAmount,
            cost_amount: costAmount,
            gross_profit: grossProfit,
            created_by: userId,
          },
        });

        await tx.quotation_lines.createMany({
          data: lineData.map((l) => ({ ...l, quotation_id: created.id })),
        });

        return created;
      }),
    );

    revalidatePath("/quotations");
    return { id: quotation.id.toString() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "登録に失敗しました。" };
  }
}

export async function updateQuotation(
  id: string,
  input: QuotationInput,
): Promise<QuotationActionResult> {
  const session = await auth();
  if (!session?.user) return { error: "ログインが必要です。" };

  const existing = await prisma.quotations.findUnique({ where: { id: BigInt(id) } });
  if (!existing) return { error: "対象の見積書が見つかりません。" };

  const validationError = await validateInput(input);
  if (validationError) return { error: validationError };

  const quotationDate = new Date(input.quotation_date);
  const { lineData, quoteAmount, costAmount, grossProfit } = computeLines(
    input.lines,
    input.is_hierarchical,
  );

  try {
    await prisma.$transaction(async (tx) => {
      await tx.quotations.update({
        where: { id: BigInt(id) },
        data: {
          reference_no: input.reference_no || null,
          customer_code: input.customer_code,
          staff_code: input.staff_code || null,
          sub_no: input.sub_no || null,
          quotation_date: quotationDate,
          counterpart_staff: input.counterpart_staff || null,
          project_name1: input.project_name1 || null,
          project_name2: input.project_name2 || null,
          delivery_terms: input.delivery_terms || null,
          delivery_place: input.delivery_place || null,
          freight_terms: input.freight_terms || null,
          payment_terms: input.payment_terms || null,
          valid_until_text: input.valid_until_text || null,
          remarks: input.remarks || null,
          is_hierarchical: input.is_hierarchical,
          tax_calculated: input.tax_calculated,
          quote_amount: quoteAmount,
          cost_amount: costAmount,
          gross_profit: grossProfit,
          updated_at: new Date(),
        },
      });
      await tx.quotation_lines.deleteMany({ where: { quotation_id: BigInt(id) } });
      await tx.quotation_lines.createMany({
        data: lineData.map((l) => ({ ...l, quotation_id: BigInt(id) })),
      });
    });

    revalidatePath("/quotations");
    revalidatePath(`/quotations/${id}`);
    return { id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "更新に失敗しました。" };
  }
}

export async function deleteQuotation(id: string): Promise<{ error?: string }> {
  const existing = await prisma.quotations.findUnique({ where: { id: BigInt(id) } });
  if (!existing) return { error: "対象の見積書が見つかりません。" };

  await prisma.quotations.delete({ where: { id: BigInt(id) } });
  revalidatePath("/quotations");
  return {};
}

export type QuotationConditions = {
  voucher_no: string;
  delivery_place: string | null;
  payment_terms: string | null;
  delivery_terms: string | null;
  freight_terms: string | null;
  valid_until_text: string | null;
};

// 得意先の前回の見積書の条件（受渡場所・支払条件・納期・荷造運賃・有効期限）。入力画面の「前回の条件を入れる」で使う。
export async function lastQuotationConditions(customerCode: string): Promise<QuotationConditions | null> {
  const session = await auth();
  if (!session?.user || !customerCode) return null;
  const q = await prisma.quotations.findFirst({
    where: { customer_code: customerCode },
    orderBy: [{ quotation_date: "desc" }, { id: "desc" }],
    select: {
      voucher_no: true,
      delivery_place: true,
      payment_terms: true,
      delivery_terms: true,
      freight_terms: true,
      valid_until_text: true,
    },
  });
  return q;
}
