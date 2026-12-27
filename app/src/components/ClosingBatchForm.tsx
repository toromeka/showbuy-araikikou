"use client";

import { Fragment, useState, useTransition } from "react";
import Link from "next/link";
import {
  previewBillingClosingBatch,
  executeBillingClosingBatch,
} from "@/lib/actions/billing-closings";
import {
  previewPaymentClosingBatch,
  executePaymentClosingBatch,
} from "@/lib/actions/payment-closings";
import type { BatchResult } from "@/lib/closing-batch";
import { closingDayLabel } from "@/lib/closing-date";

// 請求更新・仕入支払更新の「まとめて実行」。開始の月〜終了の月の締め日ごとに、古い順に続けて締める
const KINDS = {
  billing: {
    name: "請求更新",
    partner: "得意先",
    amount: "売上金額",
    paid: "入金額",
    balance: "今回請求額",
    basePath: "/billing-closings",
    preview: previewBillingClosingBatch,
    execute: executeBillingClosingBatch,
  },
  payment: {
    name: "仕入支払更新",
    partner: "仕入先",
    amount: "仕入金額",
    paid: "支払額",
    balance: "今回支払額",
    basePath: "/payment-closings",
    preview: previewPaymentClosingBatch,
    execute: executePaymentClosingBatch,
  },
} as const;

const CLOSING_DAY_OPTIONS = [
  { value: "all", label: "すべての締日" },
  { value: "5", label: "5日" },
  { value: "10", label: "10日" },
  { value: "15", label: "15日" },
  { value: "20", label: "20日" },
  { value: "25", label: "25日" },
  { value: "31", label: "月末" },
];

const yen = (n: number) => Math.round(n).toLocaleString();
const slash = (d: string) => d.replaceAll("-", "/");

export function ClosingBatchForm({
  kind,
  defaultFrom,
  defaultTo,
}: {
  kind: keyof typeof KINDS;
  defaultFrom: string;
  defaultTo: string;
}) {
  const k = KINDS[kind];
  const [closingDay, setClosingDay] = useState("all");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [fromMonth, setFromMonth] = useState(defaultFrom);
  const [toMonth, setToMonth] = useState(defaultTo);
  const [preview, setPreview] = useState<BatchResult | null>(null);
  const [done, setDone] = useState<BatchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPreviewPending, startPreview] = useTransition();
  const [isExecutePending, startExecute] = useTransition();
  const day = () => (closingDay === "all" ? "all" : Number(closingDay));

  function reset() {
    setPreview(null);
    setDone(null);
    setError(null);
  }

  function handlePreview(e: React.FormEvent) {
    e.preventDefault();
    reset();
    startPreview(async () => {
      const r = await k.preview(day(), fromMonth, toMonth);
      if (r.error) setError(r.error);
      else setPreview(r);
    });
  }

  function handleExecute() {
    const n = preview?.steps.filter((s) => s.count > 0).length ?? 0;
    if (
      !confirm(
        `${n}回分の${k.name}を、古い締め日から順に続けて実行します。対象の伝票は締め済みになります。よろしいですか？`,
      )
    )
      return;
    setError(null);
    startExecute(async () => {
      const r = await k.execute(day(), fromMonth, toMonth);
      if (r.error) setError(r.error);
      else {
        setPreview(null);
        setDone(r);
      }
    });
  }

  const result = done ?? preview;
  const active = result?.steps.filter((s) => s.count > 0) ?? [];

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-6">
      <div>
        <h2 className="text-sm font-bold text-slate-700">
          まとめて実行（複数の月を締め日ごとに続けて締める）
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          開始の月から終了の月まで、毎月の締め日ごとに{k.name}
          を古い順に続けて行います（締日「すべての締日」では、{k.partner}
          ごとにそれぞれの締日で締めます）。結果は1か月ずつ実行したときと同じで、締め日ごとに1件の
          {k.name}として履歴に残ります（取り消しは新しいものから1件ずつ）。
          先に「プレビュー」で締め日ごとの件数と金額を確認してください。プレビューでは何も締めません。今日より後の締め日は締めません。
        </p>
      </div>
      <form
        onSubmit={handlePreview}
        className="grid grid-cols-2 gap-4 sm:grid-cols-4"
      >
        <label className="col-span-2 block sm:col-span-1">
          <span className="mb-1 block text-xs font-medium text-slate-600">
            締日
          </span>
          <select
            value={closingDay}
            onChange={(e) => (setClosingDay(e.target.value), reset())}
            className="input"
          >
            {CLOSING_DAY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">
            開始の月
          </span>
          <input
            type="month"
            placeholder="2025-10"
            value={fromMonth}
            onChange={(e) => (setFromMonth(e.target.value), reset())}
            required
            className="input"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">
            終了の月
          </span>
          <input
            type="month"
            placeholder="2026-09"
            value={toMonth}
            onChange={(e) => (setToMonth(e.target.value), reset())}
            required
            className="input"
          />
        </label>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={isPreviewPending || isExecutePending}
            className="rounded border border-blue-300 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-60"
          >
            {isPreviewPending ? "集計中..." : "プレビュー"}
          </button>
        </div>
      </form>

      {error && (
        <p className="rounded bg-red-50 px-4 py-3 text-sm text-red-600">
          {error}
        </p>
      )}

      {result && (
        <div className="space-y-3">
          {done ? (
            <p className="rounded bg-green-50 px-4 py-3 text-sm text-green-700">
              {active.length}回分の{k.name}
              を実行しました。下の「履歴」から、締め日ごとの内容を確認できます。
            </p>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-slate-600">
                {active.length > 0
                  ? `${active.length}回分の${k.name}を行います。`
                  : `締める${k.partner}がありません。`}
              </p>
              {active.length > 0 && (
                <button
                  type="button"
                  onClick={handleExecute}
                  disabled={isExecutePending}
                  className="rounded bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {isExecutePending
                    ? "実行中..."
                    : `この内容でまとめて実行する`}
                </button>
              )}
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
                <tr>
                  <th className="pb-2">締め日</th>
                  <th className="pb-2 text-right">{k.partner}数</th>
                  <th className="pb-2 text-right">前回残高</th>
                  <th className="pb-2 text-right">{k.amount}</th>
                  <th className="pb-2 text-right">消費税額</th>
                  <th className="pb-2 text-right">{k.paid}</th>
                  <th className="pb-2 text-right">{k.balance}</th>
                  {done && <th className="pb-2 pl-4">履歴</th>}
                </tr>
              </thead>
              <tbody>
                {result.steps.map((s) => {
                  const key = `${s.as_of_date}-${s.closing_day}`;
                  const open = openKey === key;
                  return (
                    <Fragment key={key}>
                      <tr
                        className={`border-b border-slate-50 ${s.count === 0 ? "text-slate-400" : ""}`}
                      >
                        <td className="py-2">
                          {slash(s.as_of_date)}
                          <span className="ml-2 text-xs text-slate-400">
                            {closingDayLabel(s.closing_day)}
                          </span>
                          {s.count > 0 && (
                            <button
                              type="button"
                              onClick={() => setOpenKey(open ? null : key)}
                              className="ml-2 text-xs text-blue-600 hover:underline"
                            >
                              {open ? "内訳を閉じる" : `${k.partner}別の内訳`}
                            </button>
                          )}
                        </td>
                        {s.count === 0 ? (
                          <td className="py-2 text-right text-xs" colSpan={6}>
                            {s.skipped_closed > 0
                              ? `締め済み（${s.skipped_closed}件）`
                              : `対象の${k.partner}なし`}
                          </td>
                        ) : (
                          <>
                            <td className="py-2 text-right">
                              {s.count.toLocaleString()}
                              {s.skipped_closed > 0 && (
                                <span className="ml-1 text-xs text-slate-400">
                                  （締め済み{s.skipped_closed}）
                                </span>
                              )}
                            </td>
                            <td className="py-2 text-right">
                              {yen(s.previous_balance)}
                            </td>
                            <td className="py-2 text-right">{yen(s.amount)}</td>
                            <td className="py-2 text-right">
                              {yen(s.tax_amount)}
                            </td>
                            <td className="py-2 text-right">
                              {yen(s.paid_amount)}
                            </td>
                            <td className="py-2 text-right font-semibold">
                              {yen(s.balance)}
                            </td>
                          </>
                        )}
                        {done && (
                          <td className="py-2 pl-4">
                            {s.closing_id && (
                              <Link
                                href={`${k.basePath}/${s.closing_id}`}
                                className="text-blue-600 hover:underline"
                              >
                                内容を見る
                              </Link>
                            )}
                          </td>
                        )}
                      </tr>
                      {open &&
                        s.items.map((i) => (
                          <tr
                            key={`${key}-${i.code}`}
                            className="border-b border-slate-50 bg-slate-50 text-xs text-slate-600"
                          >
                            <td className="py-1.5 pl-6">
                              {i.code} {i.name}
                            </td>
                            <td></td>
                            <td className="py-1.5 text-right">
                              {yen(i.previous_balance)}
                            </td>
                            <td className="py-1.5 text-right">
                              {yen(i.amount)}
                            </td>
                            <td className="py-1.5 text-right">
                              {yen(i.tax_amount)}
                            </td>
                            <td className="py-1.5 text-right">
                              {yen(i.paid_amount)}
                            </td>
                            <td
                              className={`py-1.5 text-right font-semibold ${i.balance < 0 ? "text-red-600" : ""}`}
                            >
                              {yen(i.balance)}
                            </td>
                            {done && <td></td>}
                          </tr>
                        ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {result.excludedFuture.length > 0 && (
            <p className="text-xs text-slate-500">
              今日より後の締め日（
              {result.excludedFuture.map((s) => slash(s.asOfDate)).join("、")}
              ）は締めません。
            </p>
          )}
        </div>
      )}
    </section>
  );
}
