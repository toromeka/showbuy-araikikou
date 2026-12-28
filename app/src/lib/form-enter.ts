import type React from "react";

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
