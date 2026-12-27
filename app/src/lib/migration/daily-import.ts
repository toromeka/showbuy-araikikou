import { prisma } from "@/lib/prisma";
import { parseCsv } from "@/lib/csv";
import { HANDWRITE_PRODUCT_CODE } from "@/lib/product-codes";
import { acquireClosingLock } from "@/lib/closing-lock";
import {
  Problems,
  advanceVoucherSequence,
  groupVoucherRows,
  insertPurchaseVouchers,
  insertReceiptVouchers,
  insertSalesVouchers,
  padNumeric,
  purchaseVoucherPlan,
  receiptVoucherPlans,
  registerOldMasters,
  salesVoucherPlan,
  taxRateLookup,
  trimOrNull,
  type ReceiptPlan,
  type Row,
  type VoucherGroup,
  type VoucherPlan,
} from "@/lib/migration/voucher-migration";
import { scannedReceiptPlans } from "@/lib/receipt-scan/to-plan";
import { insertPaymentVouchers, isPaymentCsv, paymentVoucherPlans, type PaymentPlan } from "@/lib/migration/payment-csv";
import type { ScanVoucher } from "@/lib/receipt-scan/schema";

// ---------------------------------------------------------------------------
// 日計伝票のCSV取り込み。
// 旧システムと並行して使う間、旧システムで入力した売上・仕入の伝票を、何度でも追加で取り込めるようにする。
// CSVはデータ移行と同じ明細単位の形式（伝票日付,伝票番号,区分,得意先/仕入先コード,得意先/仕入先名,商品コード,
// 商品名,規格,数量,単位,単価,金額,備考,担当者コード,担当者名,摘要名）で、売上と仕入が混ざっていてよい。
//
// - 区分「売上」の行は売上伝票、「仕入」の行は仕入伝票。「摘要」（メモ行）・「売値」（値引き行）などは、
//   同じ伝票番号の売上・仕入の行と同じ伝票に入れる。メモ行だけの伝票は、コードが仕入先マスタにだけあれば仕入、
//   得意先マスタにだけあれば売上、どちらとも決められなければ、同じファイルの中で伝票番号が近い方に入れる
// - 同じ伝票番号が既に登録されていれば取り込まない（内容が同じなら「取り込み済み」、違えば一覧に表示する）
// - 取り込んだ売上は未請求、仕入は未払として登録し、次回の請求更新・仕入支払更新の対象になる
//   （締め済みの期間の伝票は、次回の請求・支払に含まれる旨を表示する）
// - マスタに無い得意先・仕入先・商品は、データ移行と同じく旧マスタ（無効）として自動で登録する
// 入金伝票は、データ移行と同じ1伝票1行のCSV（伝票日付,伝票番号,得意先コード,得意先名,区分,金額,手数料,相殺,
// 手形決済日,入金日付）を、日計伝票のCSVと一緒に（またはどちらか一方だけ）取り込める。
// 取り込んだ入金は、伝票日付を含む期間の請求更新で「今回入金額」として差し引かれる。
// 支払伝票は、旧システムの支払チェックリストのCSV（1明細1行。src/lib/migration/payment-csv.ts）を取り込める。
// 取り込んだ支払は、伝票日付を含む期間の仕入支払更新で「支払額」として差し引かれる。
// ---------------------------------------------------------------------------

export type ImportedSide = {
  toImport: number;
  lines: number;
  alreadyImported: number;
  conflicts: { voucher_no: string; reason: string }[];
  // 締め済みの期間（最後の請求更新・支払更新の締め日以前）の日付の伝票
  closedPeriod: { voucher_no: string; date: string; partner: string }[];
  dateFrom: string | null;
  dateTo: string | null;
};

export type DailyImportPreview = {
  errors: string[];
  warnings: string[];
  sales: ImportedSide;
  purchases: ImportedSide;
  receipts: ImportedSide;
  payments: ImportedSide;
  newCustomers: { code: string; name: string }[];
  newSuppliers: { code: string; name: string }[];
  newProductCount: number;
  newProductSamples: { code: string; name: string }[];
};

type Plan = {
  preview: DailyImportPreview;
  sales: VoucherPlan[];
  purchases: VoucherPlan[];
  receipts: ReceiptPlan[];
  payments: PaymentPlan[];
  newCustomers: { code: string; name: string }[];
  newSuppliers: { code: string; name: string }[];
  newProducts: { code: string; name: string; spec: string | null; active: boolean }[];
};

// scannedVouchers: 入金チェックリストをAIで読み取り、画面で確かめた入金伝票（src/lib/receipt-scan）。入金伝票のCSVの代わりに使う
// payment: 支払伝票のCSV（省略時は無し）
export type DailyImportFiles = { daily: string | null; receipt: string | null; payment?: string | null; scannedVouchers?: ScanVoucher[] };

const SALES_KINDS = new Set(["売上", "売値"]);

// 売上と仕入が混ざったCSVの行を、伝票番号ごとに売上・仕入に振り分ける
function splitRows(
  rows: Row[],
  customerCodes: Set<string>,
  supplierCodes: Set<string>,
  problems: Problems,
): { sales: { rows: Row[]; rowNos: number[] }; purchases: { rows: Row[]; rowNos: number[] } } {
  const byVoucher = new Map<string, { row: Row; rowNo: number }[]>();
  for (const [i, r] of rows.entries()) {
    const no = trimOrNull(r["伝票番号"]);
    const key = no ? padNumeric(no, 6) : `__${i}`; // 番号が空の行は、groupVoucherRows でエラーとして表示される
    if (!byVoucher.has(key)) byVoucher.set(key, []);
    byVoucher.get(key)!.push({ row: r, rowNo: i + 2 });
  }

  const sales = { rows: [] as Row[], rowNos: [] as number[] };
  const purchases = { rows: [] as Row[], rowNos: [] as number[] };
  const add = (side: typeof sales, e: { row: Row; rowNo: number }) => {
    side.rows.push(e.row);
    side.rowNos.push(e.rowNo);
  };
  const salesNos: number[] = [];
  const purchaseNos: number[] = [];
  const undecided: [string, { row: Row; rowNo: number }[]][] = [];

  for (const [no, entries] of byVoucher) {
    const kinds = entries.map((e) => trimOrNull(e.row["区分"]) ?? "");
    const hasSales = kinds.some((k) => SALES_KINDS.has(k));
    const hasPurchase = kinds.includes("仕入");
    if (hasSales && hasPurchase) {
      // 1枚の伝票に売上と仕入の行がある場合は、それぞれの伝票に分ける（メモ行などは、コードが同じ側に入れる）
      const salesCode = trimOrNull(entries.find((e) => SALES_KINDS.has(trimOrNull(e.row["区分"]) ?? ""))!.row["得意先/仕入先コード"]);
      for (const e of entries) {
        const k = trimOrNull(e.row["区分"]) ?? "";
        if (k === "仕入" || (!SALES_KINDS.has(k) && trimOrNull(e.row["得意先/仕入先コード"]) !== salesCode)) add(purchases, e);
        else add(sales, e);
      }
      salesNos.push(Number(no));
      purchaseNos.push(Number(no));
    } else if (hasSales) {
      entries.forEach((e) => add(sales, e));
      salesNos.push(Number(no));
    } else if (hasPurchase) {
      entries.forEach((e) => add(purchases, e));
      purchaseNos.push(Number(no));
    } else {
      undecided.push([no, entries]);
    }
  }

  // メモ行だけの伝票（どちらの伝票か区分からは分からない）
  const nearest = (nos: number[], n: number) => nos.reduce((m, x) => Math.min(m, Math.abs(x - n)), Infinity);
  for (const [no, entries] of undecided) {
    const code = padNumeric(trimOrNull(entries[0].row["得意先/仕入先コード"]) ?? "", 4);
    const isCustomer = customerCodes.has(code);
    const isSupplier = supplierCodes.has(code);
    let side: "sales" | "purchases" | null = null;
    if (isSupplier && !isCustomer) side = "purchases";
    else if (isCustomer && !isSupplier) side = "sales";
    else if (/^\d+$/.test(no) && (salesNos.length > 0 || purchaseNos.length > 0)) {
      side = nearest(salesNos, Number(no)) <= nearest(purchaseNos, Number(no)) ? "sales" : "purchases";
    }
    if (!side) {
      problems.error(`伝票${no}（${entries[0].rowNo}行目）はメモ行だけで、売上・仕入のどちらの伝票か判断できません。`);
      continue;
    }
    entries.forEach((e) => add(side === "sales" ? sales : purchases, e));
  }
  return { sales, purchases };
}

export async function planDailyImport(files: DailyImportFiles): Promise<Plan> {
  const problems = new Problems();
  const rows = files.daily !== null ? parseCsv(files.daily, { trim: false }) : [];
  if (files.daily !== null && rows.length === 0) problems.error("日計伝票のCSVにデータ行がありませんでした。");
  const receiptRows = files.receipt !== null ? parseCsv(files.receipt, { trim: false }) : [];
  if (files.receipt !== null && receiptRows.length === 0) problems.error("入金伝票のCSVにデータ行がありませんでした。");
  // 入金伝票のCSVを日計伝票の欄に選んだ（またはその逆の）ときにわかるようにする
  if (rows.length > 0 && !("得意先/仕入先コード" in rows[0]) && "得意先コード" in rows[0]) {
    problems.error("日計伝票の欄に、入金伝票のCSVが選ばれているようです。入金伝票のCSVは「入金伝票のCSV」の欄で選んでください。");
  }
  if (receiptRows.length > 0 && "得意先/仕入先コード" in receiptRows[0]) {
    problems.error("入金伝票の欄に、日計伝票のCSVが選ばれているようです。日計伝票のCSVは「日計伝票のCSV」の欄で選んでください。");
  }
  const paymentText = files.payment ?? null;
  const paymentRows = paymentText !== null ? parseCsv(paymentText, { trim: false }) : [];
  if (paymentText !== null && paymentRows.length === 0) problems.error("支払伝票のCSVにデータ行がありませんでした。");
  if (isPaymentCsv(rows[0])) {
    problems.error("日計伝票の欄に、支払伝票のCSVが選ばれているようです。支払伝票のCSVは「支払伝票のCSV」の欄で選んでください。");
  }
  if (isPaymentCsv(receiptRows[0])) {
    problems.error("入金伝票の欄に、支払伝票のCSVが選ばれているようです。支払伝票のCSVは「支払伝票のCSV」の欄で選んでください。");
  }
  if (paymentRows.length > 0 && !isPaymentCsv(paymentRows[0])) {
    const which = "得意先/仕入先コード" in paymentRows[0] ? "日計伝票" : "得意先コード" in paymentRows[0] ? "入金伝票" : null;
    problems.error(
      which
        ? `支払伝票の欄に、${which}のCSVが選ばれているようです。${which}のCSVは「${which}のCSV」の欄で選んでください。`
        : "支払伝票のCSVに見出し「仕入先コード」「支払金額」がありません。",
    );
  }

  const [customers, suppliers, productRows, staffRows, taxRates, banks] = await Promise.all([
    prisma.customers.findMany({ select: { code: true, rounding_method: true, billing_customer_code: true } }),
    prisma.suppliers.findMany({ select: { code: true, rounding_method: true } }),
    prisma.products.findMany({ select: { code: true } }),
    prisma.staff.findMany({ select: { code: true } }),
    prisma.tax_rate_history.findMany(),
    prisma.banks.findMany({ select: { code: true, name: true } }),
  ]);
  const customerMap = new Map(customers.map((c) => [c.code, c]));
  const supplierMap = new Map(suppliers.map((s) => [s.code, s]));
  const productCodes = new Set(productRows.map((p) => p.code));
  const staffCodes = new Set(staffRows.map((s) => s.code));
  const taxRateOn = taxRateLookup(taxRates);

  const split = splitRows(rows, new Set(customerMap.keys()), new Set(supplierMap.keys()), problems);
  const salesGroups = groupVoucherRows("売上", split.sales.rows, problems, split.sales.rowNos);
  const purchaseGroups = groupVoucherRows("仕入", split.purchases.rows, problems, split.purchases.rowNos);

  // --- 既に登録されている伝票番号（取り込み済み・内容が違うもの）を除く ---
  const existingSales = await prisma.sales_vouchers.findMany({
    where: { voucher_no: { in: salesGroups.map((g) => g.voucher_no) } },
    select: { voucher_no: true, voucher_date: true, customer_code: true, sales_amount: true, _count: { select: { sales_voucher_lines: true } } },
  });
  const existingPurchases = await prisma.purchase_vouchers.findMany({
    where: { voucher_no: { in: purchaseGroups.map((g) => g.voucher_no) } },
    select: { voucher_no: true, voucher_date: true, supplier_code: true, subtotal_amount: true, _count: { select: { purchase_voucher_lines: true } } },
  });
  type Existing = { date: string; partner: string; amount: number; lines: number };
  const exSales = new Map<string, Existing>(
    existingSales.map((v) => [
      v.voucher_no,
      { date: v.voucher_date.toISOString().slice(0, 10), partner: v.customer_code, amount: Number(v.sales_amount), lines: v._count.sales_voucher_lines },
    ]),
  );
  const exPurchases = new Map<string, Existing>(
    existingPurchases.map((v) => [
      v.voucher_no,
      { date: v.voucher_date.toISOString().slice(0, 10), partner: v.supplier_code, amount: Number(v.subtotal_amount), lines: v._count.purchase_voucher_lines },
    ]),
  );
  const sift = (groups: VoucherGroup[], existing: Map<string, Existing>, partnerLabel: string) => {
    const fresh: VoucherGroup[] = [];
    let already = 0;
    const conflicts: { voucher_no: string; reason: string }[] = [];
    for (const g of groups) {
      const ex = existing.get(g.voucher_no);
      if (!ex) {
        fresh.push(g);
        continue;
      }
      const amount = g.lines.reduce((a, l) => a + l.amount, 0);
      const diffs: string[] = [];
      if (ex.date !== g.date) diffs.push(`日付（登録済み ${ex.date} / CSV ${g.date}）`);
      if (ex.partner !== g.partner_code) diffs.push(`${partnerLabel}（登録済み ${ex.partner} / CSV ${g.partner_code}）`);
      if (ex.amount !== amount) diffs.push(`金額（登録済み ${ex.amount.toLocaleString()} / CSV ${amount.toLocaleString()}）`);
      if (ex.lines !== g.lines.length) diffs.push(`明細の行数（登録済み ${ex.lines} / CSV ${g.lines.length}）`);
      if (diffs.length === 0) already++;
      else conflicts.push({ voucher_no: g.voucher_no, reason: diffs.join("、") });
    }
    return { fresh, already, conflicts };
  };
  const salesSift = sift(salesGroups, exSales, "得意先");
  const purchaseSift = sift(purchaseGroups, exPurchases, "仕入先");

  // --- 入金伝票（同じ伝票番号が登録済みなら、日付・得意先・金額を比べる） ---
  const receiptPlans = files.scannedVouchers
    ? scannedReceiptPlans(files.scannedVouchers, problems)
    : receiptVoucherPlans(receiptRows, problems);
  const existingReceipts = new Map(
    (
      await prisma.receipt_vouchers.findMany({
        where: { voucher_no: { in: receiptPlans.map((r) => r.voucher_no) } },
        select: { voucher_no: true, voucher_date: true, customer_code: true, subtotal_amount: true },
      })
    ).map((v) => [v.voucher_no, { date: v.voucher_date.toISOString().slice(0, 10), partner: v.customer_code, amount: Number(v.subtotal_amount) }]),
  );
  const receipts: ReceiptPlan[] = [];
  let receiptsAlready = 0;
  const receiptConflicts: { voucher_no: string; reason: string }[] = [];
  for (const r of receiptPlans) {
    const ex = existingReceipts.get(r.voucher_no);
    if (!ex) {
      receipts.push(r);
      continue;
    }
    const diffs: string[] = [];
    if (ex.date !== r.voucher_date) diffs.push(`日付（登録済み ${ex.date} / CSV ${r.voucher_date}）`);
    if (ex.partner !== r.customer_code) diffs.push(`得意先（登録済み ${ex.partner} / CSV ${r.customer_code}）`);
    if (ex.amount !== r.amount) diffs.push(`金額（登録済み ${ex.amount.toLocaleString()} / CSV ${r.amount.toLocaleString()}）`);
    if (diffs.length === 0) receiptsAlready++;
    else receiptConflicts.push({ voucher_no: r.voucher_no, reason: diffs.join("、") });
  }

  // --- 支払伝票（同じ伝票番号が登録済みなら、日付・仕入先・金額を比べる） ---
  const paymentPlans =
    paymentRows.length > 0 && isPaymentCsv(paymentRows[0])
      ? paymentVoucherPlans(paymentRows, problems, new Map(banks.map((b) => [b.name.trim(), b.code])))
      : [];
  const existingPayments = new Map(
    (
      await prisma.payment_vouchers.findMany({
        where: { voucher_no: { in: paymentPlans.map((p) => p.voucher_no) } },
        select: { voucher_no: true, voucher_date: true, supplier_code: true, subtotal_amount: true },
      })
    ).map((v) => [v.voucher_no, { date: v.voucher_date.toISOString().slice(0, 10), partner: v.supplier_code, amount: Number(v.subtotal_amount) }]),
  );
  // 仕入・支払の集計開始日より前の日付の伝票（旧残高を合わせるための伝票など）は取り込まない
  const settings = await prisma.company_settings.findUnique({ where: { id: 1 }, select: { payment_start_date: true } });
  const paymentStart = settings?.payment_start_date ? settings.payment_start_date.toISOString().slice(0, 10) : null;
  const beforeStart = paymentStart ? paymentPlans.filter((p) => p.voucher_date < paymentStart) : [];
  if (beforeStart.length > 0) {
    const nos = beforeStart.map((p) => p.voucher_no);
    problems.warnings.push(
      `仕入・支払の集計開始日（${paymentStart!.replaceAll("-", "/")}）より前の日付の支払伝票${beforeStart.length}件は、旧残高の調整分として取り込みません（伝票番号 ${nos.slice(0, 10).join("、")}${nos.length > 10 ? " ほか" : ""}）。`,
    );
  }
  const payments: PaymentPlan[] = [];
  let paymentsAlready = 0;
  const paymentConflicts: { voucher_no: string; reason: string }[] = [];
  for (const p of paymentPlans) {
    if (paymentStart && p.voucher_date < paymentStart) continue;
    const ex = existingPayments.get(p.voucher_no);
    if (!ex) {
      payments.push(p);
      continue;
    }
    const diffs: string[] = [];
    if (ex.date !== p.voucher_date) diffs.push(`日付（登録済み ${ex.date} / CSV ${p.voucher_date}）`);
    if (ex.partner !== p.supplier_code) diffs.push(`仕入先（登録済み ${ex.partner} / CSV ${p.supplier_code}）`);
    if (ex.amount !== p.amount) diffs.push(`金額（登録済み ${ex.amount.toLocaleString()} / CSV ${p.amount.toLocaleString()}）`);
    if (diffs.length === 0) paymentsAlready++;
    else paymentConflicts.push({ voucher_no: p.voucher_no, reason: diffs.join("、") });
  }

  // --- マスタに無いコード（旧マスタとして無効状態で自動登録する） ---
  const newCustomers = new Map<string, { code: string; name: string; latest: string }>();
  const newSuppliers = new Map<string, { code: string; name: string; latest: string }>();
  const newProducts = new Map<string, { code: string; name: string; spec: string | null; active: boolean; latest: string }>();
  const blankedStaff = new Set<string>();
  const noteNew = (target: typeof newCustomers, code: string, name: string, date: string) => {
    const cur = target.get(code);
    if (!cur || (date >= cur.latest && name)) target.set(code, { code, name: name || cur?.name || "", latest: date });
  };
  for (const g of salesSift.fresh) if (!customerMap.has(g.partner_code)) noteNew(newCustomers, g.partner_code, g.partner_name, g.date);
  for (const g of purchaseSift.fresh) if (!supplierMap.has(g.partner_code)) noteNew(newSuppliers, g.partner_code, g.partner_name, g.date);
  for (const r of receipts) if (!customerMap.has(r.customer_code)) noteNew(newCustomers, r.customer_code, r.customer_name, r.voucher_date);
  for (const p of payments) if (!supplierMap.has(p.supplier_code)) noteNew(newSuppliers, p.supplier_code, p.supplier_name, p.voucher_date);
  for (const g of [...salesSift.fresh, ...purchaseSift.fresh]) {
    for (const l of g.lines) {
      if (!l.product_code || productCodes.has(l.product_code)) continue;
      if (l.product_code === HANDWRITE_PRODUCT_CODE) {
        newProducts.set(l.product_code, { code: l.product_code, name: "手打ち商品", spec: null, active: true, latest: "9999-12-31" });
        continue;
      }
      const cur = newProducts.get(l.product_code);
      if (!cur || g.date >= cur.latest) {
        newProducts.set(l.product_code, { code: l.product_code, name: l.product_name, spec: l.spec, active: false, latest: g.date });
      }
    }
    if (g.staff && !staffCodes.has(g.staff)) blankedStaff.add(g.staff);
  }
  for (const c of newCustomers.values()) if (!c.name) c.name = `旧得意先${c.code}`;
  for (const s of newSuppliers.values()) if (!s.name) s.name = `旧仕入先${s.code}`;

  // --- 伝票（消費税の計算は画面から入力したときと同じ。売上は未請求、仕入は未払で登録する） ---
  const sales = salesSift.fresh.map((g) =>
    salesVoucherPlan(g, customerMap.get(g.partner_code)?.rounding_method ?? 0, taxRateOn(g.date), staffCodes),
  );
  const purchases = purchaseSift.fresh.map((g) =>
    purchaseVoucherPlan(g, supplierMap.get(g.partner_code)?.rounding_method ?? 0, taxRateOn(g.date), staffCodes, false),
  );

  // --- 締め済みの期間の伝票（次回の請求更新・仕入支払更新に含まれる） ---
  const rootOf = (code: string) => customerMap.get(code)?.billing_customer_code ?? code;
  const lastBilled = new Map(
    (
      await prisma.billing_records.groupBy({
        by: ["customer_code"],
        where: { billing_closings: { is_reversed: false } },
        _max: { period_to: true },
      })
    ).map((r) => [r.customer_code, r._max.period_to?.toISOString().slice(0, 10) ?? ""]),
  );
  const lastPaid = new Map(
    (
      await prisma.payment_records.groupBy({
        by: ["supplier_code"],
        where: { payment_closings: { is_reversed: false } },
        _max: { period_to: true },
      })
    ).map((r) => [r.supplier_code, r._max.period_to?.toISOString().slice(0, 10) ?? ""]),
  );
  const closedSales = sales
    .filter((v) => (lastBilled.get(rootOf(v.partner_code)) ?? "") >= v.voucher_date)
    .map((v) => ({ voucher_no: v.voucher_no, date: v.voucher_date, partner: v.partner_code }));
  // 請求更新済みの期間の日付の入金は、その後の請求更新の対象期間（前回締めの翌日〜）に入らないため請求に反映されない
  const closedReceipts = receipts
    .filter((r) => (lastBilled.get(rootOf(r.customer_code)) ?? "") >= r.voucher_date)
    .map((r) => ({ voucher_no: r.voucher_no, date: r.voucher_date, partner: r.customer_code }));
  // 支払更新済みの期間の日付の支払は、その後の仕入支払更新の対象期間（前回締めの翌日〜）に入らないため支払に反映されない
  const closedPayments = payments
    .filter((p) => (lastPaid.get(p.supplier_code) ?? "") >= p.voucher_date)
    .map((p) => ({ voucher_no: p.voucher_no, date: p.voucher_date, partner: p.supplier_code }));
  const closedPurchases = purchases
    .filter((v) => (lastPaid.get(v.partner_code) ?? "") >= v.voucher_date)
    .map((v) => ({ voucher_no: v.voucher_no, date: v.voucher_date, partner: v.partner_code }));

  if (blankedStaff.size > 0) {
    problems.warnings.push(`担当者マスタに無い担当者コード（${[...blankedStaff].join("、")}）は、伝票の担当者を空欄にして取り込みます。`);
  }
  problems.finish();

  const side = (
    plans: { voucher_date: string; lines: unknown[] }[],
    s: { already: number; conflicts: ImportedSide["conflicts"] },
    closedPeriod: ImportedSide["closedPeriod"],
  ): ImportedSide => {
    const dates = plans.map((v) => v.voucher_date).sort();
    return {
      toImport: plans.length,
      lines: plans.reduce((a, v) => a + v.lines.length, 0),
      alreadyImported: s.already,
      conflicts: s.conflicts,
      closedPeriod,
      dateFrom: dates[0] ?? null,
      dateTo: dates[dates.length - 1] ?? null,
    };
  };
  const byCode = (a: { code: string }, b: { code: string }) => (a.code < b.code ? -1 : 1);
  return {
    preview: {
      errors: problems.errors,
      warnings: problems.warnings,
      sales: side(sales, salesSift, closedSales),
      purchases: side(purchases, purchaseSift, closedPurchases),
      receipts: side(receipts, { already: receiptsAlready, conflicts: receiptConflicts }, closedReceipts),
      payments: side(payments, { already: paymentsAlready, conflicts: paymentConflicts }, closedPayments),
      newCustomers: [...newCustomers.values()].map(({ code, name }) => ({ code, name })).sort(byCode),
      newSuppliers: [...newSuppliers.values()].map(({ code, name }) => ({ code, name })).sort(byCode),
      newProductCount: newProducts.size,
      newProductSamples: [...newProducts.values()].slice(0, 20).map(({ code, name }) => ({ code, name })),
    },
    sales,
    purchases,
    receipts,
    payments,
    newCustomers: [...newCustomers.values()].map(({ code, name }) => ({ code, name })),
    newSuppliers: [...newSuppliers.values()].map(({ code, name }) => ({ code, name })),
    newProducts: [...newProducts.values()].map(({ code, name, spec, active }) => ({ code, name, spec, active })),
  };
}

// 取り込みの実行（1つのトランザクションで行い、途中で失敗したら何も登録しない）
export async function executeDailyImport(files: DailyImportFiles, userId: string | null): Promise<DailyImportPreview> {
  const plan = await planDailyImport(files);
  if (plan.preview.errors.length > 0) return plan.preview;
  if (plan.sales.length === 0 && plan.purchases.length === 0 && plan.receipts.length === 0 && plan.payments.length === 0) {
    return plan.preview;
  }

  await prisma.$transaction(
    async (tx) => {
      // 請求更新・仕入支払更新と同時に動かないようにする（未請求・未払の伝票が途中で増えないように）
      await acquireClosingLock(tx, "billing_closing");
      await acquireClosingLock(tx, "payment_closing");
      await registerOldMasters(tx, plan.newCustomers, plan.newSuppliers, plan.newProducts);
      await insertSalesVouchers(tx, plan.sales, userId);
      await insertPurchaseVouchers(tx, plan.purchases, userId);
      await insertReceiptVouchers(tx, plan.receipts, userId);
      await insertPaymentVouchers(tx, plan.payments, userId);
      await advanceVoucherSequence(tx, "sales", plan.sales.map((v) => v.voucher_no));
      await advanceVoucherSequence(tx, "purchase", plan.purchases.map((v) => v.voucher_no));
      await advanceVoucherSequence(tx, "receipt", plan.receipts.map((v) => v.voucher_no));
      await advanceVoucherSequence(tx, "payment", plan.payments.map((v) => v.voucher_no));
    },
    { timeout: 5 * 60 * 1000, maxWait: 30 * 1000 },
  );
  return plan.preview;
}
