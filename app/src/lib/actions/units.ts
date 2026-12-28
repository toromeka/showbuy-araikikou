"use server";

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { auth } from "@/auth";
import { HANDWRITE_PRODUCT_CODE } from "@/lib/product-codes";

// 単位の欄でF8（または「一覧」）を押したときの候補。
// 売上・仕入伝票と見積書の明細で実際に使った単位から、次の順に並べる（同じ単位は上の方だけに出す）:
//   1. 商品マスタの単位  2. この商品で使った単位  3. 同じ規格で使った単位
//   4. 似た商品名で使った単位（pg_trgm の類似度）  5. よく使う単位（全体の回数順）  6. 単位マスタ
export type UnitSource = "master" | "product" | "spec" | "similar" | "frequent" | "unit_master";
export type UnitSuggestion = { unit: string; source: UnitSource; count: number; last_used: string | null };

type Row = { unit: string; n: number; last_used: Date | null };

// 明細の単位をまとめて見る（売上・仕入・見積）
const LINES = Prisma.sql`(
  SELECT l.unit, l.product_code, l.product_name, l.spec, v.voucher_date AS d
    FROM sales_voucher_lines l JOIN sales_vouchers v ON v.id = l.voucher_id
  UNION ALL
  SELECT l.unit, l.product_code, l.product_name, l.spec, v.voucher_date
    FROM purchase_voucher_lines l JOIN purchase_vouchers v ON v.id = l.voucher_id
  UNION ALL
  SELECT l.unit, l.product_code, l.product_name, l.spec, q.quotation_date
    FROM quotation_lines l JOIN quotations q ON q.id = l.quotation_id
) x`;

const grouped = (where: Prisma.Sql, limit: number) => prisma.$queryRaw<Row[]>`
  SELECT btrim(unit) AS unit, count(*)::int AS n, max(d) AS last_used
    FROM ${LINES}
   WHERE unit IS NOT NULL AND btrim(unit) <> '' AND ${where}
   GROUP BY btrim(unit)
   ORDER BY n DESC, last_used DESC NULLS LAST
   LIMIT ${limit}`;

// よく使う単位は全明細の集計なので、しばらく覚えておく
let frequentCache: { at: number; rows: Row[] } | null = null;
const FREQUENT_TTL_MS = 10 * 60 * 1000;

async function frequentUnits(): Promise<Row[]> {
  if (frequentCache && Date.now() - frequentCache.at < FREQUENT_TTL_MS) return frequentCache.rows;
  const rows = await grouped(Prisma.sql`TRUE`, 100);
  frequentCache = { at: Date.now(), rows };
  return rows;
}

export async function suggestUnits(input: { productCode: string; productName: string; spec: string }): Promise<UnitSuggestion[]> {
  const session = await auth();
  if (!session?.user) return [];
  const code = input.productCode.trim();
  const name = input.productName.trim();
  const spec = input.spec.trim();
  const byCode = code !== "" && code !== HANDWRITE_PRODUCT_CODE;

  const [master, product, sameSpec, similar, frequent, unitMaster] = await Promise.all([
    byCode ? prisma.products.findUnique({ where: { code }, select: { unit_code: true } }) : null,
    byCode
      ? grouped(Prisma.sql`product_code = ${code}`, 10)
      : name
        ? grouped(Prisma.sql`product_name = ${name}`, 10)
        : ([] as Row[]),
    spec ? grouped(Prisma.sql`spec = ${spec}`, 10) : ([] as Row[]),
    name.length >= 2 ? grouped(Prisma.sql`product_name <> ${name} AND similarity(product_name, ${name}) >= 0.3`, 10) : ([] as Row[]),
    frequentUnits(),
    prisma.units.findMany({ select: { name: true }, orderBy: { code: "asc" } }),
  ]);

  const out: UnitSuggestion[] = [];
  const seen = new Set<string>();
  const add = (unit: string | null | undefined, source: UnitSource, count = 0, last: Date | null = null) => {
    const u = (unit ?? "").trim();
    if (!u || seen.has(u)) return;
    seen.add(u);
    out.push({ unit: u, source, count, last_used: last ? last.toISOString().slice(0, 10) : null });
  };
  add(master?.unit_code, "master");
  for (const r of product) add(r.unit, "product", r.n, r.last_used);
  for (const r of sameSpec) add(r.unit, "spec", r.n, r.last_used);
  for (const r of similar) add(r.unit, "similar", r.n, r.last_used);
  for (const r of frequent) add(r.unit, "frequent", r.n, r.last_used);
  for (const u of unitMaster) add(u.name, "unit_master");
  return out;
}
