"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

// 伝票の入力途中の内容を、このブラウザ（localStorage）に自動で保存しておく。
// エラーで画面を読み込み直したり、うっかり画面を閉じたりしても、次に同じ入力画面を開くと
// 「入力途中の内容が残っています [戻す] [捨てる]」と出て、戻せる。保存に成功したら消す。

const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 1週間より古いものは使わない
type Stored<T> = { at: number; data: T };

const noopSubscribe = () => () => {};

export function useFormDraft<T>(storageKey: string | null, snapshot: T, apply: (data: T) => void) {
  const json = JSON.stringify(snapshot);
  const initialJson = useRef(json);
  // 画面を開いたときに残っていた入力途中の内容（「戻す」「捨てる」を選ぶまでは上書きしない）
  const [pending, setPending] = useState<Stored<T> | null>(() => {
    if (typeof window === "undefined" || !storageKey) return null;
    try {
      const s = JSON.parse(localStorage.getItem(storageKey) ?? "null") as Stored<T> | null;
      return s && Date.now() - s.at < DRAFT_MAX_AGE_MS ? s : null;
    } catch {
      return null;
    }
  });
  // サーバーで描いた画面と食い違わないよう、お知らせはブラウザで表示し終えてから出す
  const isClient = useSyncExternalStore(noopSubscribe, () => true, () => false);

  useEffect(() => {
    if (!storageKey || pending) return;
    if (json === initialJson.current) return; // 何も入力していない
    try {
      localStorage.setItem(storageKey, JSON.stringify({ at: Date.now(), data: JSON.parse(json) }));
    } catch {
      // 保存できなくても入力は続けられる
    }
  }, [storageKey, json, pending]);

  return {
    pending: isClient ? pending : null,
    restore() {
      if (!pending) return;
      apply(pending.data);
      setPending(null);
    },
    discard() {
      if (storageKey) localStorage.removeItem(storageKey);
      setPending(null);
    },
    /** 保存に成功したとき */
    clear() {
      if (storageKey) localStorage.removeItem(storageKey);
    },
  };
}

export function DraftBanner({ at, onRestore, onDiscard }: { at: number; onRestore: () => void; onDiscard: () => void }) {
  const d = new Date(at);
  const when = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800" data-testid="draft-banner">
      <p>
        <span className="font-semibold">保存していない入力途中の内容が残っています</span>（{when} に自動保存）。戻しますか？
      </p>
      <div className="flex gap-2">
        <button type="button" onClick={onRestore} className="rounded bg-amber-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-amber-700">
          戻す
        </button>
        <button type="button" onClick={onDiscard} className="rounded border border-amber-300 bg-white px-4 py-1.5 text-sm text-amber-800 hover:bg-amber-100">
          捨てる
        </button>
      </div>
    </div>
  );
}
