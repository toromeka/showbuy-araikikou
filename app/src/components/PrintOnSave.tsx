"use client";

import { useSyncExternalStore } from "react";
import { requestPrint } from "@/lib/actions/print";

type DocType = "delivery_note" | "quotation";

// 「保存と同時に印刷する」のチェック。最後に選んだ状態をこのブラウザに覚えておく（帳票ごと）
const keyOf = (docType: DocType) => `print-on-save:${docType}`;
const EVENT = "print-on-save-change";

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

export function usePrintOnSave(docType: DocType): [boolean, (v: boolean) => void] {
  const checked = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(keyOf(docType)) === "1",
    () => false,
  );
  const set = (v: boolean) => {
    localStorage.setItem(keyOf(docType), v ? "1" : "0");
    window.dispatchEvent(new Event(EVENT));
  };
  return [checked, set];
}

export function PrintOnSaveCheckbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4" />
      {label}
    </label>
  );
}

// 保存した後、印刷を依頼して、次の画面に印刷の状況を表示させるためのURLのパラメータ（print_job=…&cassette=…）を返す
export async function printAfterSave(docType: DocType, id: string): Promise<string> {
  const r = await requestPrint(docType, id);
  return r.ok ? `print_job=${encodeURIComponent(r.jobId)}&cassette=${r.cassette}` : `print_error=${encodeURIComponent(r.message)}`;
}
