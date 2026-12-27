"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updatePaymentStartDate } from "@/lib/actions/payment-closings";

// 支払伝票の集計開始日。旧システムで旧残高を合わせるために入れた支払伝票（古い日付の伝票）を、仕入支払更新に含めないための設定
export function PaymentStartDateForm({
  current,
  canEdit,
  before,
}: {
  current: string;
  canEdit: boolean;
  before: { count: number; total: number } | null;
}) {
  const router = useRouter();
  const [date, setDate] = useState(current);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, start] = useTransition();

  function save() {
    setMessage(null);
    setError(null);
    start(async () => {
      const r = await updatePaymentStartDate(date);
      if (r.error) setError(r.error);
      else {
        setMessage("保存しました。");
        router.refresh();
      }
    });
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-sm font-bold text-slate-700">支払伝票の集計開始日</h2>
      <p className="mt-1 text-xs text-slate-500">
        この日より前の日付の支払伝票（旧システムで旧残高を合わせるために入れた伝票など）は、仕入支払更新の支払額に含めません。日計伝票取込の支払伝票のCSVからも取り込みません。
        空にすると、すべての支払伝票を含めます。
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          disabled={!canEdit}
          className="input w-48"
          aria-label="支払伝票の集計開始日"
        />
        {canEdit && (
          <button
            type="button"
            onClick={save}
            disabled={isPending || date === current}
            className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {isPending ? "保存中..." : "保存"}
          </button>
        )}
        {!canEdit && <span className="text-xs text-slate-400">変更は管理者のみできます。</span>}
        {message && <span className="text-sm text-green-700">{message}</span>}
        {error && <span className="text-sm text-red-600">{error}</span>}
      </div>
      {before && before.count > 0 && (
        <p className="mt-2 text-xs text-slate-600">
          この日より前の支払伝票: {before.count.toLocaleString()}件・合計 {Math.round(before.total).toLocaleString()}円（仕入支払更新に含めません）
        </p>
      )}
    </section>
  );
}
