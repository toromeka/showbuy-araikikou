import { Problems, padNumeric, toIsoDate, type ReceiptPlan } from "@/lib/migration/voucher-migration";
import { SCAN_CATEGORIES, type ScanVoucher } from "@/lib/receipt-scan/schema";

// 入金チェックリストから読み取り、確認の画面で直した伝票を、登録する入金伝票の形にする。
// 登録の形はCSVからの取り込み（receiptVoucherPlans）と同じ:
// - 手数料・相殺の明細は、区分「その他」で備考を「振込手数料」「相殺」にする
// - 備考の「9/25」のような日付は、CSVの入金日付と同じく「入金日 2026/09/25」にする（年は伝票日付から決める）

// 備考の「月/日」に年を付ける。伝票日付と半年以上離れる場合は、前の年・次の年とみなす
function noteWithYear(note: string, voucherDate: string): string {
  const m = note.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!m) return note;
  const [y, vm] = voucherDate.split("-").map(Number);
  const nm = Number(m[1]);
  const year = nm - vm > 6 ? y - 1 : vm - nm > 6 ? y + 1 : y;
  const iso = toIsoDate(`${year}/${m[1]}/${m[2]}`);
  return iso ? `入金日 ${iso.replaceAll("-", "/")}` : note;
}

export function scannedReceiptPlans(vouchers: ScanVoucher[], problems: Problems): ReceiptPlan[] {
  const plans: ReceiptPlan[] = [];
  const seen = new Set<string>();
  for (const [i, v] of vouchers.entries()) {
    const noRaw = v.voucher_no.trim();
    const where = `伝票番号${noRaw || `（${i + 1}件目）`}`;
    const date = toIsoDate(v.voucher_date.replaceAll("-", "/"));
    const codeRaw = v.customer_code.trim();
    if (!/^\d+$/.test(noRaw)) problems.error(`${where}: 伝票番号は数字で入力してください。`);
    if (!date) problems.error(`${where}: 伝票日付「${v.voucher_date}」が正しくありません。`);
    if (!/^\d+$/.test(codeRaw)) problems.error(`${where}: 得意先コード「${codeRaw}」が正しくありません。`);
    if (v.lines.length === 0) problems.error(`${where}: 明細がありません。`);
    if (!/^\d+$/.test(noRaw) || !date || !/^\d+$/.test(codeRaw) || v.lines.length === 0) continue;

    const voucher_no = padNumeric(noRaw, 6);
    if (seen.has(voucher_no)) {
      problems.error(`${where}: 同じ伝票番号が2回あります。`);
      continue;
    }
    seen.add(voucher_no);

    const lines: ReceiptPlan["lines"] = [];
    let ok = true;
    for (const [n, l] of v.lines.entries()) {
      const at = `${where}の${n + 1}行目`;
      if (!SCAN_CATEGORIES.includes(l.category)) {
        problems.error(`${at}: 区分「${l.category}」は登録できません。`);
        ok = false;
        continue;
      }
      if (!Number.isInteger(l.amount)) {
        problems.error(`${at}: 金額は整数で入力してください。`);
        ok = false;
        continue;
      }
      const due = l.bill_due_date.trim() ? toIsoDate(l.bill_due_date.trim().replaceAll("-", "/")) : null;
      if (l.bill_due_date.trim() && !due) {
        problems.error(`${at}: 手形決済日「${l.bill_due_date}」が正しくありません。`);
        ok = false;
        continue;
      }
      const raw = l.note.trim();
      const special = l.category === "手数料" ? "振込手数料" : l.category === "相殺" ? "相殺" : null;
      const note = special ? (raw ? `${special} ${raw}` : special) : raw ? noteWithYear(raw, date) : null;
      lines.push({
        category: special ? "その他" : l.category,
        amount: l.amount,
        note: note ? note.slice(0, 100) : null,
        bill_due_date: due,
        bill_no: l.bill_no.trim() ? l.bill_no.trim().slice(0, 30) : null,
      });
    }
    if (!ok) continue;
    plans.push({
      voucher_no,
      customer_code: padNumeric(codeRaw, 4),
      customer_name: v.customer_name.trim(),
      voucher_date: date,
      amount: lines.reduce((a, l) => a + l.amount, 0),
      lines,
    });
  }
  return plans;
}
