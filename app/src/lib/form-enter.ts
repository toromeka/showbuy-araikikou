import type React from "react";
import { useEffect, useRef } from "react";

// 伝票の入力画面で、入力欄でEnterを押してもフォームが送信（保存）されないようにする。
// 保存は「保存」ボタンを押したときだけ。Enterは次の入力欄へ移る（旧システムと同じ操作感）。
// 各欄がEnterを自分で使う場合（商品コードの確定・候補の選択など）は、その欄が preventDefault するのでここでは何もしない。
export function handleVoucherEnter(e: React.KeyboardEvent<HTMLFormElement>) {
  if (e.key !== "Enter" || e.defaultPrevented || e.nativeEvent.isComposing) return;
  const target = e.target as HTMLElement;
  if (target.tagName !== "INPUT" && target.tagName !== "SELECT") return; // テキストエリアは改行、ボタンは押す
  const type = (target as HTMLInputElement).type;
  if (type === "submit" || type === "button") return;
  e.preventDefault();
  const fields = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>(
      'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled])',
    ),
  ).filter((el) => el.offsetParent !== null);
  const i = fields.indexOf(target);
  if (i >= 0) fields[i + 1]?.focus();
}

// ---- 明細のある伝票（売上・仕入）のEnterの順番 ----
// 得意先・仕入先の欄（data-nav="customer"）→ まだ何も入っていない明細行の商品コード → order の順に明細の各欄（aria-label）
// → 最後の欄で次の明細行の商品コード（最後の行なら行を1つ足す）。それ以外の欄は handleVoucherEnter（次の入力欄へ）。

/** 行を1つ足して、その行の商品コードにカーソルを置く関数を返す */
export function useAddLineAndFocus(linesLength: number, addLine: () => void) {
  const pending = useRef(false);
  useEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    const rows = document.querySelectorAll<HTMLElement>("tr[data-line]");
    rows[rows.length - 1]?.querySelector<HTMLInputElement>('input[aria-label="商品コード"]')?.focus();
  }, [linesLength]);
  return () => {
    pending.current = true;
    addLine();
  };
}

export function handleLineEnter(
  e: React.KeyboardEvent<HTMLFormElement>,
  order: string[],
  lineIsEmpty: (index: number) => boolean,
  addLineAndFocus: () => void,
) {
  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
  const t = e.target as HTMLElement;
  const focusIn = (row: Element | undefined, label: string) => row?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.focus();
  const rows = Array.from(e.currentTarget.querySelectorAll("tr[data-line]"));
  if (t.dataset.nav === "customer") {
    e.preventDefault();
    const empty = rows.find((_, i) => lineIsEmpty(i));
    if (empty) focusIn(empty, order[0]);
    else addLineAndFocus();
    return;
  }
  const row = t.closest("tr[data-line]");
  const i = order.indexOf(t.getAttribute("aria-label") ?? "");
  if (row && i >= 0) {
    // 商品コードの欄は自分でEnterを使う（商品を引く）が、カーソルはここで次へ移す
    e.preventDefault();
    if (i < order.length - 1) return void focusIn(row, order[i + 1]);
    const at = rows.indexOf(row);
    if (at < rows.length - 1) focusIn(rows[at + 1], order[0]);
    else addLineAndFocus();
    return;
  }
  handleVoucherEnter(e);
}
