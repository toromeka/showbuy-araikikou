import { digits, normalizeCompanyName } from "@/lib/scan-import/supplier-match";

// 読み取った伝票が、登録済みの「伝票の種類」（テンプレート、scan_voucher_templates）のどれに当てはまるかを判定する。
// 当てはまれば、そのテンプレートの仕入先にする。どれにも当てはまらなければ「新しい種類の伝票」として案内を出す。

export type TemplateForMatch = {
  id: number;
  supplier_code: string;
  match_names: string;
  match_phones: string;
};

export const splitLines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => x !== "");

export function matchTemplate(
  read: { name: string | null; phone: string | null },
  templates: TemplateForMatch[],
): TemplateForMatch | null {
  const readDigits = digits(read.phone);
  const readName = read.name ? normalizeCompanyName(read.name) : "";

  const hits = templates.filter((t) => {
    // 電話・FAX番号（10桁以上）が読み取った文字列に含まれる
    if (
      readDigits.length >= 10 &&
      splitLines(t.match_phones).some((p) => {
        const d = digits(p);
        return d.length >= 10 && readDigits.includes(d);
      })
    ) {
      return true;
    }
    // 会社名が一致する、または片方がもう片方を含む（3文字以上の名前のとき）
    if (readName.length < 2) return false;
    return splitLines(t.match_names)
      .map(normalizeCompanyName)
      .some(
        (n) =>
          n.length >= 2 &&
          (n === readName || (n.length >= 3 && readName.includes(n)) || (readName.length >= 3 && n.includes(readName))),
      );
  });
  if (hits.length === 0) return null;
  // 複数当てはまっても、すべて同じ仕入先なら最初のものにする。仕入先が分かれる場合は決めない
  return hits.every((h) => h.supplier_code === hits[0].supplier_code) ? hits[0] : null;
}
