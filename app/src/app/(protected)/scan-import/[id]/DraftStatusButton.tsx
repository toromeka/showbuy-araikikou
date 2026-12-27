"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setDraftDiscardedAction } from "@/lib/actions/scan-import";

// 「取り込まない」（読み取りの誤りで伝票でないものを拾った・同じ伝票を2回スキャンした など）と、その取り消し
export function DraftStatusButton({ id, discarded }: { id: string; discarded: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleClick() {
    if (!discarded && !confirm("この伝票は取り込まないことにします。よろしいですか？（あとで戻せます）")) return;
    startTransition(async () => {
      const r = await setDraftDiscardedAction(id, !discarded);
      if (r.error) {
        setError(r.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={handleClick}
        disabled={isPending}
        className="rounded border border-slate-300 bg-white px-4 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60"
      >
        {discarded ? "未登録に戻す" : "取り込まない"}
      </button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </span>
  );
}
