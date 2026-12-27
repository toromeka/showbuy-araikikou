"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { unsettleOrphanPurchases, updatePaymentStartDate } from "@/lib/actions/payment-closings";

// 仕入・支払の集計開始日。旧システムで旧残高を合わせるために入れた支払伝票（古い日付の伝票）を、仕入支払更新に含めないための設定。
// あわせて、データ移行で「支払更新済み」にした仕入伝票（仕入支払更新の実績が無いもの）を未払に戻す操作も置く
export function PaymentStartDateForm({
  current,
  canEdit,
  before,
  orphan,
}: {
  current: string;
  canEdit: boolean;
  before: { count: number; total: number } | null;
  orphan: { count: number; total: number; from: string | null; to: string | null } | null;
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

  function unsettle() {
    if (!orphan) return;
    if (
      !confirm(
        `支払更新済みになっている仕入伝票${orphan.count}件（仕入支払更新の履歴が無いもの）を「未払」に戻します。\n戻した仕入伝票は、次の仕入支払更新（まとめて実行）の仕入金額に入ります。よろしいですか？`,
      )
    )
      return;
    setMessage(null);
    setError(null);
    start(async () => {
      const r = await unsettleOrphanPurchases();
      if (r.error) setError(r.error);
      else {
        setMessage(`${(r.count ?? 0).toLocaleString()}件の仕入伝票を未払に戻しました。`);
        router.refresh();
      }
    });
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-sm font-bold text-slate-700">仕入・支払の集計開始日</h2>
      <p className="mt-1 text-xs text-slate-500">
        この日より前の日付の仕入伝票・支払伝票（旧システムで旧残高を合わせるために入れた伝票など）は、仕入支払更新の仕入金額・支払額に含めません。日計伝票取込の支払伝票のCSVからも取り込みません。
        空にすると、すべての伝票を含めます。
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          disabled={!canEdit}
          className="input w-48"
          aria-label="仕入・支払の集計開始日"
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
      {orphan && orphan.count > 0 && (
        <div className="mt-4 rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-semibold">
            仕入支払更新の履歴が無いのに「支払更新済み」になっている仕入伝票が {orphan.count.toLocaleString()}件・合計 {Math.round(orphan.total).toLocaleString()}円（税抜）あります
            {orphan.from && orphan.to && `（${orphan.from.replaceAll("-", "/")} 〜 ${orphan.to.replaceAll("-", "/")}）`}。
          </p>
          <p className="mt-1 text-xs">
            データ移行のときに、支払伝票が無かったため締め済みとして取り込んだ仕入伝票です。このままでは仕入支払更新の仕入金額に入らず、支払だけが引かれて残高がマイナスになります。
            支払伝票を取り込んで仕入支払更新をやり直す場合は「未払に戻す」を押してから、まとめて実行してください（集計開始日より前の日付の伝票はそのままです）。
          </p>
          {canEdit && (
            <button
              type="button"
              onClick={unsettle}
              disabled={isPending}
              className="mt-3 rounded bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
            >
              {isPending ? "処理中..." : "未払に戻す"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
