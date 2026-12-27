import { z } from "zod";

// 入金チェックリスト（旧システムの印刷物）から読み取る内容。AIの構造化出力の形であり、確認の画面で直す形でもある。
// この部品はブラウザ側（確認の画面）でも使うため、DBやAPIには触れないこと。

// チェックリストに印字される区分。手数料・相殺は、登録するときに区分「その他」の明細にする（備考に「振込手数料」「相殺」）
export const SCAN_CATEGORIES = ["現金", "振込", "手形", "手数料", "相殺", "その他"] as const;
export type ScanCategory = (typeof SCAN_CATEGORIES)[number];

export const ScanLineSchema = z.object({
  category: z.enum(SCAN_CATEGORIES).describe("区分（印字どおり）"),
  amount: z.number().int().describe("入金金額（円。カンマを除いた整数。マイナスは負の数）"),
  note: z.string().describe("備考欄の文字（例: 9/25）。空欄なら空文字"),
  bill_due_date: z.string().describe("手形決済日（YYYY-MM-DD）。空欄なら空文字"),
  bill_no: z.string().describe("手形No。空欄なら空文字"),
});

export const ScanVoucherSchema = z.object({
  voucher_no: z.string().describe("伝票番号（印字どおりの数字。例: 006646）"),
  voucher_date: z.string().describe("伝票日付（YYYY-MM-DD）"),
  customer_code: z.string().describe("得意先コード（印字どおりの数字。例: 0079）"),
  customer_name: z.string().describe("得意先名（印字どおり）"),
  lines: z.array(ScanLineSchema).describe("明細（No 1, 2, ... の順。伝票計の行は含めない）"),
  printed_total: z.number().int().nullable().describe("「伝票計」の金額。伝票計の行が無ければ null"),
});

export const ScanTotalsSchema = z.object({
  cash: z.number().int().describe("現金計"),
  transfer: z.number().int().describe("振込計"),
  fee: z.number().int().describe("手数料計"),
  bill: z.number().int().describe("手形計"),
  offset: z.number().int().describe("相殺計"),
  other: z.number().int().describe("その他計"),
  total: z.number().int().describe("入金合計"),
});

export const ScanResultSchema = z.object({
  vouchers: z.array(ScanVoucherSchema).describe("伝票番号の順に、すべての伝票"),
  totals: ScanTotalsSchema.nullable().describe("最後のページの区分ごとの合計。印字されていなければ null"),
  notes: z.array(z.string()).describe("読み取れなかった所・自信のない所（例: 「伝票番号006700の金額がかすれている」）。無ければ空"),
});

export type ScanLine = z.infer<typeof ScanLineSchema>;
export type ScanVoucher = z.infer<typeof ScanVoucherSchema>;
export type ScanTotals = z.infer<typeof ScanTotalsSchema>;
export type ScanResult = z.infer<typeof ScanResultSchema>;

// 区分ごとの合計の見出し（最後のページの「現金計」「振込計」…）
export const TOTAL_ITEMS: { key: keyof ScanTotals; label: string; category: ScanCategory | null }[] = [
  { key: "cash", label: "現金計", category: "現金" },
  { key: "transfer", label: "振込計", category: "振込" },
  { key: "fee", label: "手数料計", category: "手数料" },
  { key: "bill", label: "手形計", category: "手形" },
  { key: "offset", label: "相殺計", category: "相殺" },
  { key: "other", label: "その他計", category: "その他" },
  { key: "total", label: "入金合計", category: null },
];

export type ScanCheck = {
  // 最後のページの合計と、読み取った明細の合計の比べ（印字が無ければ null）
  totals: { label: string; printed: number; computed: number }[] | null;
  // 「伝票計」と明細の合計が合わない伝票
  voucherTotalMismatches: { voucher_no: string; printed: number; computed: number }[];
  // 伝票番号の抜け（読み落とし、または旧システムで削除した伝票）
  missingNos: string[];
  duplicateNos: string[];
};

// 読み取った内容の検算。合計が印字と合えば、金額の読み違いが無いことの確かめになる
export function checkScan(result: Pick<ScanResult, "vouchers" | "totals">): ScanCheck {
  const sums = new Map<string, number>();
  for (const v of result.vouchers) for (const l of v.lines) sums.set(l.category, (sums.get(l.category) ?? 0) + l.amount);
  const grand = [...sums.values()].reduce((a, b) => a + b, 0);
  const totals = result.totals
    ? TOTAL_ITEMS.map((t) => ({
        label: t.label,
        printed: result.totals![t.key],
        computed: t.category ? (sums.get(t.category) ?? 0) : grand,
      }))
    : null;

  const voucherTotalMismatches = result.vouchers
    .filter((v) => v.printed_total !== null)
    .map((v) => ({ voucher_no: v.voucher_no, printed: v.printed_total!, computed: v.lines.reduce((a, l) => a + l.amount, 0) }))
    .filter((x) => x.printed !== x.computed);

  const nos = result.vouchers.map((v) => v.voucher_no.trim()).filter((n) => /^\d+$/.test(n));
  const seen = new Set<string>();
  const duplicateNos = [...new Set(nos.filter((n) => (seen.has(n) ? true : (seen.add(n), false))))];
  const missingNos: string[] = [];
  if (nos.length > 1) {
    const nums = [...new Set(nos.map(Number))].sort((a, b) => a - b);
    const width = Math.max(...nos.map((n) => n.length));
    for (let i = 1; i < nums.length && missingNos.length <= 50; i++) {
      // 番号が大きく飛んでいる所は、別の期間のリストが混ざったとみなして数えない
      if (nums[i] - nums[i - 1] > 20) continue;
      for (let n = nums[i - 1] + 1; n < nums[i]; n++) missingNos.push(String(n).padStart(width, "0"));
    }
  }
  return { totals, voucherTotalMismatches, missingNos, duplicateNos };
}

export function scanCheckOk(c: ScanCheck): boolean {
  return (c.totals?.every((t) => t.printed === t.computed) ?? true) && c.voucherTotalMismatches.length === 0 && c.duplicateNos.length === 0;
}
