// 見積書の印刷と入力画面で共通の決まりごと（ブラウザ側からも使うため、他のモジュールに依存しない）

// 見積書1枚の明細の行数（今お使いの御見積書と同じ21行。最後の明細の次の行に「※ 合 計 ※」が入る）
export const QUOTATION_ROWS_PER_PAGE = 21;

// 商品名・規格の欄に、文字を小さくせずに1行で印刷できる文字数（半角換算。全角は2）。
// 欄の幅79.5mm（文字を置ける幅75.5mm）に、14.5pxの等幅フォントの半角（約1.92mm）が39文字入る。
export const QUOTATION_NAME_MAX = 39;

export type QuotationLineKind = "item" | "note" | "blank" | "heading";

// 明細の行の種類。数量も単価も無い行は「注記」（文字だけを印刷する行）、何も無い行は「空行」。
// 以前の入力画面では注記の行も数量0で保存されていたため、数量0で単価が無い行も注記として扱う。
export function quotationLineKind(l: {
  level: number;
  name: string | null | undefined;
  spec: string | null | undefined;
  quantity: number | null;
  hasPrice: boolean;
}): QuotationLineKind {
  if (l.level > 0) return "heading";
  const hasText = !!(l.name?.trim() || l.spec?.trim());
  if (!l.hasPrice && (l.quantity == null || l.quantity === 0)) return hasText ? "note" : "blank";
  return "item";
}
