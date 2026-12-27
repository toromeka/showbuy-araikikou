import { prisma } from "@/lib/prisma";

// 見積の入力画面（新規・編集・複製）で使うデータ

export type QuotationConditionOptions = {
  delivery_place: string[];
  payment_terms: string[];
  delivery_terms: string[];
  freight_terms: string[];
  valid_until_text: string[];
};

const CONDITION_FIELDS = ["delivery_place", "payment_terms", "delivery_terms", "freight_terms", "valid_until_text"] as const;

// 条件の欄の入力候補。これまでの見積書で使われた文言を、使われた回数の多い順に最大30件
export async function quotationConditionOptions(): Promise<QuotationConditionOptions> {
  const entries = await Promise.all(
    CONDITION_FIELDS.map(async (field) => {
      const rows = await prisma.quotations.groupBy({
        by: [field],
        where: { [field]: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { id: "desc" } },
        take: 30,
      });
      const values = rows
        .map((r) => (r as Record<string, unknown>)[field])
        .filter((v): v is string => typeof v === "string" && v.trim() !== "");
      return [field, values] as const;
    }),
  );
  return Object.fromEntries(entries) as QuotationConditionOptions;
}

export async function quotationFormMasters() {
  const [customers, staffOptions, conditionOptions] = await Promise.all([
    prisma.customers.findMany({
      where: { is_active: true },
      orderBy: { code: "asc" },
      select: { code: true, name1: true, staff_code: true, honorific: true },
    }),
    prisma.staff.findMany({ where: { is_active: true }, orderBy: { code: "asc" } }),
    quotationConditionOptions(),
  ]);
  return { customers, staffOptions, conditionOptions };
}

// 保存済みの見積書を入力画面の初期値にする（編集・複製で使う）。
// 複製のときは見積日を今日にする。
export async function quotationFormDefaults(id: string, opts: { copy?: boolean } = {}) {
  if (!/^\d+$/.test(id)) return null;
  const quotation = await prisma.quotations.findUnique({
    where: { id: BigInt(id) },
    include: { quotation_lines: { orderBy: { line_no: "asc" } } },
  });
  if (!quotation) return null;
  return {
    voucher_no: quotation.voucher_no,
    defaults: {
      customer_code: quotation.customer_code,
      staff_code: quotation.staff_code,
      quotation_date: opts.copy ? todayStr() : quotation.quotation_date.toISOString().slice(0, 10),
      reference_no: opts.copy ? null : quotation.reference_no,
      sub_no: opts.copy ? null : quotation.sub_no,
      counterpart_staff: quotation.counterpart_staff,
      project_name1: quotation.project_name1,
      project_name2: quotation.project_name2,
      delivery_terms: quotation.delivery_terms,
      delivery_place: quotation.delivery_place,
      freight_terms: quotation.freight_terms,
      payment_terms: quotation.payment_terms,
      valid_until_text: quotation.valid_until_text,
      remarks: quotation.remarks,
      is_hierarchical: quotation.is_hierarchical,
      tax_calculated: quotation.tax_calculated,
      lines: quotation.quotation_lines.map((l) => {
        // 以前の入力画面で注記の行が数量0・金額0で保存されていたものは、数量を空欄にして注記の行として開く
        const legacyNote = l.level === 0 && l.quote_price == null && l.quantity != null && Number(l.quantity) === 0;
        return {
          key: String(l.id),
          level: l.level,
          product_code: l.product_code ?? "",
          product_name: l.product_name ?? "",
          spec: l.spec ?? "",
          unit: l.unit ?? "",
          quantity: legacyNote ? "" : (l.quantity?.toString() ?? ""),
          cost_price: l.cost_price?.toString() ?? "",
          quote_price: l.quote_price?.toString() ?? "",
        };
      }),
    },
  };
}

export function todayStr(): string {
  // 日本時間の今日
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}
