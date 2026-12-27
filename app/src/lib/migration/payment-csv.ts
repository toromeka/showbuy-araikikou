import type { Prisma } from "@/generated/prisma/client";
import { Problems, padNumeric, toDate, toIsoDate, trimOrNull, type Row } from "@/lib/migration/voucher-migration";

// ---------------------------------------------------------------------------
// 支払伝票のCSV（旧システムの「支払チェックリスト」を出力したもの）の読み込み。日計伝票取込（daily-import.ts）から使う。
// 1明細1行の形式: 伝票番号,仕入先コード,仕入先名,伝票日付,行番号,区分,支払金額,備考,銀行名,手形決済日
// - 同じ伝票番号の行を1枚の支払伝票にまとめる（行番号の順）
// - 区分は 現金・振込・手形・手数料・値引・相殺・その他。こちらの支払伝票の区分は 現金・振込・手形・その他 なので、
//   手数料・値引・相殺は区分「その他」にして、備考の先頭に「振込手数料」「値引」「相殺」と入れる（入金伝票の取り込みと同じ考え方）
// - 銀行名は、銀行マスタ（自社以外の銀行も含む）の銀行名と一致すれば振込先銀行にする。一致しなければ備考に残す
// ---------------------------------------------------------------------------

export type PaymentPlan = {
  voucher_no: string;
  supplier_code: string;
  supplier_name: string;
  voucher_date: string;
  amount: number;
  lines: { category: string; amount: number; note: string | null; bank_code: string | null; bill_due_date: string | null }[];
};

// 支払伝票の区分にそのまま入れられる区分と、「その他」にして備考に名前を残す区分
const DIRECT = ["現金", "振込", "手形", "その他"];
const AS_OTHER: Record<string, string> = { 手数料: "振込手数料", 値引: "値引", 相殺: "相殺" };

// 見出しの空白（「備　考」の全角空白など）を無視して列を取り出す
function normalizeRow(r: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(r)) out[k.replace(/[\s\u3000]/g, "")] = v;
  return out;
}

function toAmount(s: string | undefined): number | null {
  const t = (s ?? "").replace(/,/g, "").trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

export function isPaymentCsv(header: Row | undefined): boolean {
  if (!header) return false;
  const keys = Object.keys(normalizeRow(header));
  return keys.includes("仕入先コード") && keys.includes("支払金額");
}

export function paymentVoucherPlans(rawRows: Row[], problems: Problems, bankCodeByName: Map<string, string>): PaymentPlan[] {
  if (rawRows.length === 0) return [];
  const rows = rawRows.map(normalizeRow);
  const required = ["伝票番号", "仕入先コード", "伝票日付", "区分", "支払金額"];
  const missing = required.filter((h) => !(h in rows[0]));
  if (missing.length > 0) {
    problems.error(`支払伝票のCSVに見出し「${missing.join("」「")}」がありません。`);
    return [];
  }

  type Line = PaymentPlan["lines"][number] & { lineNo: number; row: number };
  const groups = new Map<string, { plan: Omit<PaymentPlan, "lines" | "amount">; lines: Line[]; bad: boolean }>();
  const unknownBanks = new Set<string>();

  for (const [i, r] of rows.entries()) {
    const where = `支払伝票 ${i + 2}行目`;
    const noRaw = trimOrNull(r["伝票番号"]);
    const codeRaw = trimOrNull(r["仕入先コード"]);
    const date = toIsoDate(r["伝票日付"]);
    const amount = toAmount(r["支払金額"]);
    const category = trimOrNull(r["区分"]) ?? "";
    if (!noRaw || !codeRaw || !date || amount === null || Number.isNaN(amount)) {
      problems.error(`${where}: 伝票番号・仕入先コード・伝票日付・支払金額のいずれかが空か、正しくありません。`);
      continue;
    }
    const voucher_no = padNumeric(noRaw, 6);
    const supplier_code = padNumeric(codeRaw, 4);
    let g = groups.get(voucher_no);
    if (!g) {
      g = { plan: { voucher_no, supplier_code, supplier_name: trimOrNull(r["仕入先名"]) ?? "", voucher_date: date }, lines: [], bad: false };
      groups.set(voucher_no, g);
    } else if (g.plan.supplier_code !== supplier_code || g.plan.voucher_date !== date) {
      problems.error(`${where}: 伝票番号${voucher_no}の行で、仕入先コードか伝票日付が前の行と違います。`);
      g.bad = true;
      continue;
    }
    if (!DIRECT.includes(category) && !(category in AS_OTHER)) {
      problems.error(`${where}: 区分「${category}」は取り込めません（現金・振込・手形・手数料・値引・相殺・その他のみ）。`);
      g.bad = true;
      continue;
    }
    const dueRaw = trimOrNull(r["手形決済日"]);
    const due = dueRaw ? toIsoDate(dueRaw) : null;
    if (dueRaw && !due) {
      problems.error(`${where}: 手形決済日「${dueRaw}」の形式が正しくありません。`);
      g.bad = true;
      continue;
    }
    const bankName = trimOrNull(r["銀行名"]);
    const bank_code = bankName ? (bankCodeByName.get(bankName) ?? null) : null;
    if (bankName && !bank_code) unknownBanks.add(bankName);

    const notes = [AS_OTHER[category], trimOrNull(r["備考"]), bankName && !bank_code ? `銀行:${bankName}` : null].filter(Boolean);
    const lineNo = Number(trimOrNull(r["行番号"]) ?? "");
    g.lines.push({
      category: category in AS_OTHER ? "その他" : category,
      amount,
      note: notes.length > 0 ? notes.join(" ").slice(0, 100) : null,
      bank_code,
      bill_due_date: category === "手形" ? due : null,
      lineNo: Number.isFinite(lineNo) && lineNo > 0 ? lineNo : g.lines.length + 1,
      row: i,
    });
  }

  if (unknownBanks.size > 0) {
    problems.warnings.push(`銀行マスタに無い銀行名（${[...unknownBanks].join("、")}）は、明細の備考に「銀行:銀行名」として残します。`);
  }

  const plans: PaymentPlan[] = [];
  for (const g of groups.values()) {
    if (g.bad || g.lines.length === 0) continue;
    const lines = [...g.lines]
      .sort((a, b) => a.lineNo - b.lineNo || a.row - b.row)
      .map((l) => ({ category: l.category, amount: l.amount, note: l.note, bank_code: l.bank_code, bill_due_date: l.bill_due_date }));
    plans.push({ ...g.plan, amount: lines.reduce((a, l) => a + l.amount, 0), lines });
  }
  return plans;
}

// 支払伝票の登録（日計伝票取込）
export async function insertPaymentVouchers(tx: Prisma.TransactionClient, payments: PaymentPlan[], userId: string | null) {
  for (let i = 0; i < payments.length; i += 500) {
    const part = payments.slice(i, i + 500);
    const created = await tx.payment_vouchers.createManyAndReturn({
      data: part.map((p) => ({
        voucher_no: p.voucher_no,
        supplier_code: p.supplier_code,
        voucher_date: toDate(p.voucher_date),
        subtotal_amount: p.amount,
        created_by: userId,
      })),
      select: { id: true, voucher_no: true },
    });
    const idOf = new Map(created.map((c) => [c.voucher_no, c.id]));
    await tx.payment_voucher_lines.createMany({
      data: part.flatMap((p) =>
        p.lines.map((l, n) => ({
          voucher_id: idOf.get(p.voucher_no)!,
          line_no: n + 1,
          category: l.category,
          amount: l.amount,
          note: l.note,
          bank_code: l.bank_code,
          bill_due_date: l.bill_due_date ? toDate(l.bill_due_date) : null,
        })),
      ),
    });
  }
}
