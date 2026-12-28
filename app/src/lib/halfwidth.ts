import type React from "react";

// 全角で入力したコード・数字を半角にする。
// - コードの欄（得意先・仕入先・商品コード、見積書番号）: data-halfwidth を付けた欄の全角英数字・記号を半角に
// - 数値の欄（数量・単価・金額など type="number"）: ブラウザ（Chrome・Edge）は全角数字を半角にするが、
//   日本語入力のまま打った「。」（小数点のつもり）や「−」（マイナス）は黙って捨てるため、12。5 が 125 になる。
//   日本語入力の確定のときに入力した文字から数値を組み立て直す
// 伝票の入力画面の <form> に {...halfWidthFormHandlers} を付けて使う（入力欄ごとの処理は要らない）。

/** 全角英数字・記号（！〜～）と全角スペースを半角に */
export function toHalfWidth(s: string): string {
  return s.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, " ");
}

/** 数値の入力として、全角の数字・小数点・マイナスを半角にし、桁区切りを取る */
export function toHalfWidthNumber(s: string): string {
  return toHalfWidth(s)
    .replace(/[。．]/g, ".")
    .replace(/[ー−‐―－]/g, "-")
    .replace(/[,、，\s]/g, "");
}

// ブラウザが黙って捨ててしまう文字（これが確定された時だけ数値を組み立て直す）
const DROPPED_BY_BROWSER = /[。、−‐―]/;

const isCodeInput = (el: EventTarget | null): el is HTMLInputElement =>
  el instanceof HTMLInputElement && el.dataset.halfwidth != null;
const isNumberInput = (el: EventTarget | null): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === "number";

// Reactの制御された入力欄に値を入れ、onChange を呼ばせる
function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const beforeComposition = new WeakMap<HTMLInputElement, string>();

export const halfWidthFormHandlers = {
  onCompositionStart(e: React.CompositionEvent<HTMLFormElement>) {
    if (isNumberInput(e.target)) beforeComposition.set(e.target, e.target.value);
  },
  onCompositionEnd(e: React.CompositionEvent<HTMLFormElement>) {
    const el = e.target;
    const data = e.data ?? "";
    // ブラウザが確定した文字を欄に入れ終わってから直す
    setTimeout(() => {
      if (isCodeInput(el)) {
        const v = toHalfWidth(el.value);
        if (v !== el.value) setInputValue(el, v);
      } else if (isNumberInput(el)) {
        // 入力欄の最後に打ち足したものとして組み立て直す（数値の欄はカーソル位置を取れないため）
        if (!DROPPED_BY_BROWSER.test(data) && el.value !== "") return;
        const v = toHalfWidthNumber((beforeComposition.get(el) ?? "") + data);
        if (v !== el.value && v !== "" && !Number.isNaN(Number(v))) setInputValue(el, v);
      }
    }, 0);
  },
  // 貼り付けなど、日本語入力を通さない入力
  onInput(e: React.FormEvent<HTMLFormElement>) {
    const el = e.target;
    if (!isCodeInput(el) || (e.nativeEvent as InputEvent).isComposing) return;
    const v = toHalfWidth(el.value);
    if (v !== el.value) setInputValue(el, v);
  },
};
