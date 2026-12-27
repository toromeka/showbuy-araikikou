// 伝票から読み取った仕入先名・電話番号を、仕入先マスタ（有効なもの）と突き合わせる。
// 確実に1社に決まる場合だけコードを返し、決まらない場合は null（確認画面で選んでもらう）。

export type SupplierForMatch = {
  code: string;
  name1: string;
  name2: string | null;
  short_name: string | null;
  phone: string | null;
  fax: string | null;
};

export type SupplierMatch = { code: string; how: "phone" | "name" | "partial" } | null;

// 会社の種類の表記（株式会社・(株)・㈱ など）や空白・記号を除き、全角英数字を半角にそろえて比べる
export function normalizeCompanyName(name: string): string {
  return name
    .normalize("NFKC")
    .replace(/株式会社|有限会社|合同会社|合資会社|合名会社|\((株|有|合|資)\)|御中|様/g, "")
    .replace(/[\s・.,，、。\-－ー()（）「」]/g, "")
    .toLowerCase();
}

export const digits = (s: string | null | undefined) => (s ?? "").normalize("NFKC").replace(/\D/g, "");

export function matchSupplier(
  read: { name: string | null; phone: string | null },
  suppliers: SupplierForMatch[],
): SupplierMatch {
  // 1. 電話・FAX番号が一致（10桁以上のときだけ。読み取った文字列に複数の番号が入っていても拾えるよう部分一致で見る）
  const readDigits = digits(read.phone);
  if (readDigits.length >= 10) {
    const hits = suppliers.filter((s) =>
      [s.phone, s.fax].some((p) => {
        const d = digits(p);
        return d.length >= 10 && readDigits.includes(d);
      }),
    );
    if (hits.length === 1) return { code: hits[0].code, how: "phone" };
  }

  const readName = read.name ? normalizeCompanyName(read.name) : "";
  if (readName.length < 2) return null;
  const names = (s: SupplierForMatch) =>
    [s.name1, s.name2 ? s.name1 + s.name2 : null, s.short_name]
      .filter((n): n is string => !!n)
      .map(normalizeCompanyName)
      .filter((n) => n.length >= 2);

  // 2. 名前が一致
  const exact = suppliers.filter((s) => names(s).includes(readName));
  if (exact.length === 1) return { code: exact[0].code, how: "name" };
  if (exact.length > 1) return null;

  // 3. 片方がもう片方を含む（「荒井商事」と「荒井商事 本社営業所」など）で、1社だけに決まる場合
  // （短すぎる名前どうしでは偶然含まれることがあるため、3文字以上の名前だけで見る）
  const partial = suppliers.filter((s) =>
    names(s).some(
      (n) => (n.length >= 3 && readName.includes(n)) || (readName.length >= 3 && n.includes(readName)),
    ),
  );
  if (partial.length === 1) return { code: partial[0].code, how: "partial" };
  return null;
}
