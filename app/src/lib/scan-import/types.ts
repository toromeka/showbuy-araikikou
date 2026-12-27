// スキャンした仕入伝票の取り込みで使う型と、読み取り結果の整形。
// 読み取り（src/lib/scan-import/extract.ts）が返すのは「伝票に書いてあったとおり」の値で、
// 仕入先マスタとの突き合わせや仕入伝票への変換は、このあとの処理（drafts.ts・確認画面）で行う。

export type ScannedLine = {
  product_name: string;
  spec: string | null;
  quantity: number | null;
  unit: string | null;
  unit_price: number | null;
  amount: number | null;
  note: string | null;
};

export type ScannedVoucher = {
  page_from: number | null;
  page_to: number | null;
  supplier_name: string | null;
  supplier_phone: string | null; // 電話・FAX（仕入先マスタとの突き合わせに使う）
  voucher_date: string | null; // YYYY-MM-DD
  supplier_voucher_no: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  lines: ScannedLine[];
  notes: string | null; // 読めなかった箇所など
};

const str = (v: unknown, max: number): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s.slice(0, max);
};

// 「1,234」「¥1,234」「△120」（マイナス）などを数値にする。読めなければ null
export function toNumberOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = String(v).normalize("NFKC").trim();
  let negative = false;
  if (/^[△▲-]/.test(s)) {
    negative = true;
    s = s.slice(1);
  }
  s = s.replace(/[¥￥,\s円]/g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return negative ? -n : n;
}

// 「2026/12/5」「2026-12-05」「R8.12.5」「令和8年12月5日」を YYYY-MM-DD にする。読めなければ null
export function toIsoDateOrNull(v: unknown): string | null {
  const s = str(v, 40)?.normalize("NFKC").replace(/\s/g, "");
  if (!s) return null;
  let y: number, m: number, d: number;
  let match = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = s.match(/^(?:R|令和)(\d{1,2}|元)[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/i))) {
    y = 2018 + (match[1] === "元" ? 1 : Number(match[1]));
    [m, d] = [Number(match[2]), Number(match[3])];
  } else {
    return null;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const intOrNull = (v: unknown): number | null => {
  const n = toNumberOrNull(v);
  return n !== null && Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * 読み取り結果（JSON）を ScannedVoucher の配列に整える。
 * 形の崩れた値は null にし、品名の無い明細行は捨てる（読み取りの出力を信用しすぎないため）。
 */
export function normalizeScannedVouchers(raw: unknown): ScannedVoucher[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { vouchers?: unknown }).vouchers)
      ? (raw as { vouchers: unknown[] }).vouchers
      : [];
  return list
    .filter((v): v is Record<string, unknown> => !!v && typeof v === "object")
    .map((v) => {
      const rawLines = Array.isArray(v.lines) ? v.lines : [];
      const lines: ScannedLine[] = rawLines
        .filter((l): l is Record<string, unknown> => !!l && typeof l === "object")
        .map((l) => ({
          product_name: str(l.product_name, 80) ?? "",
          spec: str(l.spec, 80),
          quantity: toNumberOrNull(l.quantity),
          unit: str(l.unit, 10),
          unit_price: toNumberOrNull(l.unit_price),
          amount: toNumberOrNull(l.amount),
          note: str(l.note, 100),
        }))
        .filter((l) => l.product_name !== "");
      return {
        page_from: intOrNull(v.page_from),
        page_to: intOrNull(v.page_to) ?? intOrNull(v.page_from),
        supplier_name: str(v.supplier_name, 120),
        supplier_phone: str(v.supplier_phone, 40),
        voucher_date: toIsoDateOrNull(v.voucher_date),
        supplier_voucher_no: str(v.supplier_voucher_no, 40),
        subtotal: toNumberOrNull(v.subtotal),
        tax: toNumberOrNull(v.tax),
        total: toNumberOrNull(v.total),
        lines,
        notes: str(v.notes, 1000),
      };
    });
}

/**
 * 読み取った明細1行を、仕入伝票の明細（数量・仕入単価）にする。
 * 単価が読めず金額と数量が読めた場合は、金額÷数量を単価にする。数量が読めない場合は1とする。
 */
export function scannedLineToCost(l: ScannedLine): { quantity: number; cost_price: number | null } {
  const quantity = l.quantity ?? 1;
  let costPrice = l.unit_price;
  if (costPrice === null && l.amount !== null && quantity !== 0) {
    costPrice = Math.round((l.amount / quantity) * 100) / 100;
  }
  return { quantity, cost_price: costPrice };
}
