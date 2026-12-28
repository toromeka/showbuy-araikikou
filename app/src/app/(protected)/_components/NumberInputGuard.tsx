"use client";

import { useEffect } from "react";

// 数値の欄（type="number"）で、キーボードの↑↓やマウスのホイールで値が勝手に増減しないようにする。
// 上下の矢印（スピンボタン）は globals.css で出さないようにしている。
export function NumberInputGuard() {
  useEffect(() => {
    const isFocusedNumber = (t: EventTarget | null) =>
      t instanceof HTMLInputElement && t.type === "number" && t === document.activeElement;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && isFocusedNumber(e.target)) e.preventDefault();
    };
    const onWheel = (e: WheelEvent) => {
      if (isFocusedNumber(e.target)) e.preventDefault();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("wheel", onWheel);
    };
  }, []);
  return null;
}
