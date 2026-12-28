import { prisma } from "@/lib/prisma";
import { closingTaxAmount } from "@/lib/closing-tax";
import { closingDateOfMonth } from "@/lib/closing-date";

// 仕入先元帳: 仕入先ごとに、仕入伝票と支払伝票を日付順に並べ、締め日ごとに消費税と残高を出す。
// 期間の始めの残高を0として計算する（既定の期間の始めは「仕入・支払の集計開始日」）。
// 消費税は仕入支払更新と同じく、締めの期間ごとに税率別の合計から計算する（仕入先マスタの税計算・端数処理）。
// 仕入支払更新の実行とは関係なく、伝票そのものから計算するので、締める前の確認や旧システムとの突き合わせに使う。

export const PAYMENT_KINDS = ["振込", "手形", "現金", "その他"] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];
type ByKind = Record<PaymentKind, number>;
const zeroKinds = (): ByKind => ({ 振込: 0, 手形: 0, 現金: 0, その他: 0 });
const kindOf = (category: string | null): PaymentKind =>
  category === "振込" || category === "手形" || category === "現金" ? category : "その他";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const toDate = (s: string) => new Date(`${s}T00:00:00.000Z`);

export type LedgerEntry =
  | {
      kind: "purchase";
      id: string;
      date: string;
      voucher_no: string;
      amount: number; // 税抜
      note: string;
    }
  | {
      kind: "payment";
      id: string;
      date: string;
      voucher_no: string;
      amount: number;
      lines: { kind: PaymentKind; amount: number; note: string; bill_due_date: string | null }[];
    };

export type LedgerPeriod = {
  from: string;
  to: string; // 締め日（期間の終わりが締め日より前なら、その日）
  partial: boolean; // 期間の終わりが締め日より前（締め日まで来ていない）
  purchase: number;
  tax: number;
  payment: number;
  byKind: ByKind;
  balance: number; // この締め日の残高（期間の始めを0として）
  entries: LedgerEntry[];
};

export type SupplierLedger = {
  code: string;
  name: string;
  closing_day: number;
  payment_day: number | null;
  is_active: boolean;
  periods: LedgerPeriod[];
  purchase: number;
  tax: number;
  payment: number;
  byKind: ByKind;
  balance: number;
  lastPaymentDate: string | null;
  // 残高が直近の何か月分の仕入（税込）にあたるか（直近3期間の平均で割る）。仕入が無ければ null
  monthsOfPurchases: number | null;
};

// 期間の範囲を、仕入先の締日で締めの期間に分ける
function periodsOf(closingDay: number, from: string, to: string): { from: string; to: string; partial: boolean }[] {
  const out: { from: string; to: string; partial: boolean }[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  let start = from;
  for (let guard = 0; guard < 400 && start <= to; guard++) {
    const end = closingDateOfMonth(closingDay, y, m);
    if (end >= start) {
      out.push(end <= to ? { from: start, to: end, partial: false } : { from: start, to, partial: true });
      const next = new Date(toDate(end).getTime() + 86400000);
      start = iso(next);
    }
    m += 1;
    if (m === 13) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

export async function supplierLedgers(from: string, to: string, onlyCode?: string): Promise<SupplierLedger[]> {
  const range = { gte: toDate(from), lte: toDate(to) };
  const supplierWhere = onlyCode ? { supplier_code: onlyCode } : {};
  const [settings, purchases, payments] = await Promise.all([
    prisma.company_settings.findUnique({ where: { id: 1 }, select: { default_closing_day: true } }),
    prisma.purchase_vouchers.findMany({
      where: { ...supplierWhere, voucher_date: range },
      select: { id: true, voucher_no: true, supplier_code: true, voucher_date: true, tax_rate: true, subtotal_amount: true, tax_amount: true, remarks: true, supplier_voucher_no: true },
      orderBy: [{ voucher_date: "asc" }, { voucher_no: "asc" }],
    }),
    prisma.payment_vouchers.findMany({
      where: { ...supplierWhere, voucher_date: range },
      select: {
        id: true,
        voucher_no: true,
        supplier_code: true,
        voucher_date: true,
        subtotal_amount: true,
        payment_voucher_lines: { select: { category: true, amount: true, note: true, bill_due_date: true }, orderBy: { line_no: "asc" } },
      },
      orderBy: [{ voucher_date: "asc" }, { voucher_no: "asc" }],
    }),
  ]);
  const codes = [...new Set([...purchases.map((p) => p.supplier_code), ...payments.map((p) => p.supplier_code), ...(onlyCode ? [onlyCode] : [])])];
  const suppliers = await prisma.suppliers.findMany({
    where: { code: { in: codes } },
    select: { code: true, name1: true, closing_day: true, payment_day: true, is_active: true, calc_method: true, rounding_method: true },
    orderBy: { code: "asc" },
  });

  return suppliers.map((s) => {
    const closingDay = s.closing_day ?? settings?.default_closing_day ?? 31;
    const myPurchases = purchases.filter((p) => p.supplier_code === s.code);
    const myPayments = payments.filter((p) => p.supplier_code === s.code);
    let balance = 0;
    const periods: LedgerPeriod[] = periodsOf(closingDay, from, to).map((p) => {
      const inP = <T extends { voucher_date: Date }>(v: T) => {
        const d = iso(v.voucher_date);
        return d >= p.from && d <= p.to;
      };
      const pur = myPurchases.filter(inP);
      const pay = myPayments.filter(inP);
      const byRate = new Map<number, { subtotal: number; voucherTax: number }>();
      for (const v of pur) {
        const g = byRate.get(Number(v.tax_rate)) ?? { subtotal: 0, voucherTax: 0 };
        g.subtotal += Number(v.subtotal_amount);
        g.voucherTax += Number(v.tax_amount);
        byRate.set(Number(v.tax_rate), g);
      }
      const purchase = pur.reduce((a, v) => a + Number(v.subtotal_amount), 0);
      // 仕入支払更新と同じ計算（仕入先マスタの税計算が伝票単位なら伝票の税額の合計、それ以外は締めで計算）
      const tax = closingTaxAmount(
        [...byRate].map(([rate, g]) => ({ rate, subtotal: g.subtotal, voucherTax: g.voucherTax })),
        s.calc_method,
        s.rounding_method,
      );
      const byKind = zeroKinds();
      for (const v of pay) {
        if (v.payment_voucher_lines.length === 0) byKind["その他"] += Number(v.subtotal_amount);
        for (const l of v.payment_voucher_lines) byKind[kindOf(l.category)] += Number(l.amount);
      }
      const payment = pay.reduce((a, v) => a + Number(v.subtotal_amount), 0);
      balance += purchase + tax - payment;
      const entries: LedgerEntry[] = [
        ...pur.map((v) => ({
          kind: "purchase" as const,
          id: v.id.toString(),
          date: iso(v.voucher_date),
          voucher_no: v.voucher_no,
          amount: Number(v.subtotal_amount),
          note: [v.supplier_voucher_no ? `先方伝票 ${v.supplier_voucher_no}` : "", v.remarks ?? ""].filter(Boolean).join(" "),
        })),
        ...pay.map((v) => ({
          kind: "payment" as const,
          id: v.id.toString(),
          date: iso(v.voucher_date),
          voucher_no: v.voucher_no,
          amount: Number(v.subtotal_amount),
          lines: v.payment_voucher_lines.map((l) => ({
            kind: kindOf(l.category),
            amount: Number(l.amount),
            note: l.note ?? "",
            bill_due_date: l.bill_due_date ? iso(l.bill_due_date) : null,
          })),
        })),
      ].sort((a, b) => (a.date === b.date ? (a.kind === b.kind ? (a.voucher_no < b.voucher_no ? -1 : 1) : a.kind === "purchase" ? -1 : 1) : a.date < b.date ? -1 : 1));
      return { ...p, purchase, tax, payment, byKind, balance, entries };
    });
    const sum = (f: (p: LedgerPeriod) => number) => periods.reduce((a, p) => a + f(p), 0);
    const byKind = zeroKinds();
    for (const p of periods) for (const k of PAYMENT_KINDS) byKind[k] += p.byKind[k];
    const full = periods.filter((p) => !p.partial).slice(-3);
    const avg = full.length > 0 ? full.reduce((a, p) => a + p.purchase + p.tax, 0) / full.length : 0;
    const lastPay = myPayments.at(-1);
    return {
      code: s.code,
      name: s.name1,
      closing_day: closingDay,
      payment_day: s.payment_day,
      is_active: s.is_active,
      periods,
      purchase: sum((p) => p.purchase),
      tax: sum((p) => p.tax),
      payment: sum((p) => p.payment),
      byKind,
      balance,
      lastPaymentDate: lastPay ? iso(lastPay.voucher_date) : null,
      monthsOfPurchases: avg > 0 ? balance / avg : null,
    };
  });
}
