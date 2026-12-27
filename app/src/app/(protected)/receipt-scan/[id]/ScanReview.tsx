"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { executeScanImport, previewScanImport, type ScanImportResult } from "@/lib/actions/receipt-scan";
import { SCAN_CATEGORIES, checkScan, scanCheckOk, type ScanLine, type ScanResult, type ScanVoucher } from "@/lib/receipt-scan/schema";
import { SideSummary } from "../../daily-import/DailyImportForm";

type Props = {
  scanId: string;
  initial: ScanResult;
  imported: boolean;
  customers: { code: string; name: string }[];
};

const fmt = (n: number) => n.toLocaleString();
const sum = (v: ScanVoucher) => v.lines.reduce((a, l) => a + l.amount, 0);
const emptyLine = (): ScanLine => ({ category: "振込", amount: 0, note: "", bill_due_date: "", bill_no: "" });
const cell = "rounded border border-slate-300 px-1.5 py-1 text-sm disabled:bg-slate-50 disabled:text-slate-600";

// 読み取った内容の確認。最後のページの合計との検算を見ながら、元の書類と見比べて直し、入金伝票として取り込む
export function ScanReview({ scanId, initial, imported, customers }: Props) {
  const [vouchers, setVouchers] = useState<ScanVoucher[]>(initial.vouchers);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [result, setResult] = useState<ScanImportResult | null>(null);
  const [pending, startTransition] = useTransition();
  const done = imported || !!result?.executed;

  const customerName = useMemo(() => new Map(customers.map((c) => [c.code, c.name])), [customers]);
  const nameOf = (code: string) => customerName.get(/^\d+$/.test(code.trim()) ? code.trim().padStart(4, "0") : code.trim());
  const check = useMemo(() => checkScan({ vouchers, totals: initial.totals }), [vouchers, initial.totals]);
  const ok = scanCheckOk(check);

  const hasIssue = (v: ScanVoucher) =>
    (v.printed_total !== null && v.printed_total !== sum(v)) || !nameOf(v.customer_code) || check.duplicateNos.includes(v.voucher_no.trim());

  // 直したら、確認の結果は古くなるので消す
  function update(i: number, f: (v: ScanVoucher) => ScanVoucher) {
    setVouchers((cur) => cur.map((v, j) => (j === i ? f(v) : v)));
    setResult(null);
  }
  const updateLine = (i: number, n: number, patch: Partial<ScanLine>) =>
    update(i, (v) => ({ ...v, lines: v.lines.map((l, k) => (k === n ? { ...l, ...patch } : l)) }));

  function run(action: typeof previewScanImport) {
    startTransition(async () => setResult(await action(scanId, vouchers)));
  }
  function handleExecute() {
    const p = result?.preview;
    if (!p) return;
    const extra = ok ? "" : "\n\n検算が合わない所が残っています。このまま取り込みますか？";
    if (!confirm(`入金伝票${p.receipts.toImport}件を取り込みます。よろしいですか？${extra}`)) return;
    run(executeScanImport);
  }

  const p = result?.preview;
  const canExecute = !!p && p.errors.length === 0 && p.receipts.toImport > 0 && !done;
  const shown = vouchers.map((v, i) => ({ v, i })).filter(({ v }) => !onlyIssues || hasIssue(v));

  return (
    <div className="space-y-6">
      <section className={`rounded-lg border p-6 ${ok ? "border-green-200 bg-green-50" : "border-red-200 bg-red-50"}`} aria-label="検算">
        <h2 className={`mb-3 text-sm font-bold ${ok ? "text-green-800" : "text-red-700"}`}>
          検算: {ok ? "読み取った金額の合計は、印字された合計とすべて一致しています" : "合わない所があります。元の書類と見比べて直してください"}
        </h2>
        {check.totals ? (
          <table className="mb-3 text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="pr-6">項目</th>
                <th className="pr-6 text-right">印字</th>
                <th className="pr-6 text-right">読み取り</th>
                <th className="text-right">差</th>
              </tr>
            </thead>
            <tbody>
              {check.totals.map((t) => (
                <tr key={t.label} className={t.printed !== t.computed ? "font-semibold text-red-700" : ""}>
                  <td className="pr-6">{t.label}</td>
                  <td className="pr-6 text-right">{fmt(t.printed)}</td>
                  <td className="pr-6 text-right">{fmt(t.computed)}</td>
                  <td className="text-right">{t.printed === t.computed ? "一致" : fmt(t.computed - t.printed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="mb-3 text-sm text-amber-800">
            最後のページの合計（現金計・振込計…入金合計）が読み取れなかったため、全体の検算はできません。元の書類と1件ずつ見比べてください。
          </p>
        )}
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
          <li>
            読み取った伝票: {vouchers.length}件（
            {vouchers.length > 0 && `${vouchers[0].voucher_no} 〜 ${vouchers[vouchers.length - 1].voucher_no}`}）
          </li>
          {check.voucherTotalMismatches.length > 0 && (
            <li className="text-red-700">
              「伝票計」と明細の合計が合わない伝票: {check.voucherTotalMismatches.map((m) => `${m.voucher_no}（伝票計 ${fmt(m.printed)} / 明細 ${fmt(m.computed)}）`).join("、")}
            </li>
          )}
          {check.duplicateNos.length > 0 && <li className="text-red-700">同じ伝票番号が2回あります: {check.duplicateNos.join("、")}</li>}
          {check.missingNos.length > 0 && (
            <li className="text-amber-800">
              伝票番号の抜け: {check.missingNos.join("、")}（読み落としか、旧システムで削除した伝票です。元の書類で確かめてください）
            </li>
          )}
          {initial.notes.map((n, i) => (
            <li key={i} className="text-amber-800">
              AIからのメモ: {n}
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-slate-600">読み取った入金伝票{!done && "（直せます）"}</h2>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} />
            確認が必要な伝票だけ表示（伝票計が合わない・得意先がマスタに無い・番号の重複）
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1040px] text-sm">
            <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
              <tr>
                <th className="pb-2 pr-2">伝票番号</th>
                <th className="pb-2 pr-2">伝票日付</th>
                <th className="w-48 pb-2 pr-2">得意先</th>
                <th className="pb-2 pr-2">区分</th>
                <th className="pb-2 pr-2 text-right">金額</th>
                <th className="pb-2 pr-2">備考</th>
                <th className="pb-2 pr-2">手形決済日</th>
                <th className="pb-2 pr-2">手形No</th>
                <th className="pb-2"></th>
              </tr>
            </thead>
            {shown.map(({ v, i }) => {
              const total = sum(v);
              const totalBad = v.printed_total !== null && v.printed_total !== total;
              const name = nameOf(v.customer_code);
              return (
                <tbody key={i} className={`border-b border-slate-200 ${hasIssue(v) ? "bg-red-50/60" : ""}`} data-voucher={v.voucher_no}>
                  {v.lines.map((l, n) => (
                    <tr key={n} className="align-top">
                      {n === 0 && (
                        <>
                          <td className="py-1 pr-2" rowSpan={v.lines.length}>
                            <input
                              aria-label="伝票番号"
                              value={v.voucher_no}
                              disabled={done}
                              onChange={(e) => update(i, (x) => ({ ...x, voucher_no: e.target.value }))}
                              className={`${cell} w-24 font-mono`}
                            />
                          </td>
                          <td className="py-1 pr-2" rowSpan={v.lines.length}>
                            <input
                              aria-label="伝票日付"
                              type="date"
                              value={v.voucher_date}
                              disabled={done}
                              onChange={(e) => update(i, (x) => ({ ...x, voucher_date: e.target.value }))}
                              className={`${cell} w-36`}
                            />
                          </td>
                          <td className="w-48 py-1 pr-2" rowSpan={v.lines.length}>
                            <input
                              aria-label="得意先コード"
                              value={v.customer_code}
                              disabled={done}
                              onChange={(e) => update(i, (x) => ({ ...x, customer_code: e.target.value }))}
                              className={`${cell} w-16 font-mono`}
                            />
                            <span className="block text-xs text-slate-500">印字: {v.customer_name}</span>
                            <span className={`block text-xs ${name ? "text-slate-600" : "font-semibold text-red-700"}`}>
                              {name ?? "得意先マスタに無いコードです（旧マスタとして登録されます）"}
                            </span>
                            <span className={`block text-xs ${totalBad ? "font-semibold text-red-700" : "text-slate-500"}`}>
                              計 {fmt(total)}
                              {v.printed_total !== null && `（伝票計 ${fmt(v.printed_total)}）`}
                            </span>
                          </td>
                        </>
                      )}
                      <td className="py-1 pr-2">
                        <select
                          aria-label="区分"
                          value={l.category}
                          disabled={done}
                          onChange={(e) => updateLine(i, n, { category: e.target.value as ScanLine["category"] })}
                          className={cell}
                        >
                          {SCAN_CATEGORIES.map((c) => (
                            <option key={c}>{c}</option>
                          ))}
                        </select>
                      </td>
                      <td className="py-1 pr-2 text-right">
                        <input
                          aria-label="金額"
                          type="number"
                          step={1}
                          value={l.amount}
                          disabled={done}
                          onChange={(e) => updateLine(i, n, { amount: Math.trunc(Number(e.target.value) || 0) })}
                          className={`${cell} w-28 text-right`}
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          aria-label="備考"
                          value={l.note}
                          disabled={done}
                          onChange={(e) => updateLine(i, n, { note: e.target.value })}
                          className={`${cell} w-20`}
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          aria-label="手形決済日"
                          type="date"
                          value={l.bill_due_date}
                          disabled={done}
                          onChange={(e) => updateLine(i, n, { bill_due_date: e.target.value })}
                          className={`${cell} w-36`}
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          aria-label="手形No"
                          value={l.bill_no}
                          disabled={done}
                          onChange={(e) => updateLine(i, n, { bill_no: e.target.value })}
                          className={`${cell} w-20`}
                        />
                      </td>
                      <td className="whitespace-nowrap py-1 text-xs">
                        {!done && (
                          <div className="flex flex-col items-start gap-0.5">
                            <button
                              type="button"
                              onClick={() => update(i, (x) => ({ ...x, lines: [...x.lines.slice(0, n + 1), emptyLine(), ...x.lines.slice(n + 1)] }))}
                              className="text-blue-600 hover:underline"
                            >
                              行を追加
                            </button>
                            {v.lines.length > 1 ? (
                              <button
                                type="button"
                                onClick={() => update(i, (x) => ({ ...x, lines: x.lines.filter((_, k) => k !== n) }))}
                                className="text-red-600 hover:underline"
                              >
                                行を削除
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  if (!confirm(`伝票${v.voucher_no}を取り込みの対象から外しますか？`)) return;
                                  setVouchers((cur) => cur.filter((_, j) => j !== i));
                                  setResult(null);
                                }}
                                className="text-red-600 hover:underline"
                              >
                                伝票を外す
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              );
            })}
          </table>
        </div>
        {!done && (
          <button
            type="button"
            onClick={() => {
              const last = vouchers[vouchers.length - 1];
              const next = last && /^\d+$/.test(last.voucher_no) ? String(Number(last.voucher_no) + 1).padStart(last.voucher_no.length, "0") : "";
              setVouchers((cur) => [
                ...cur,
                { voucher_no: next, voucher_date: last?.voucher_date ?? "", customer_code: "", customer_name: "", lines: [emptyLine()], printed_total: null },
              ]);
              setOnlyIssues(false);
              setResult(null);
            }}
            className="mt-3 rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
          >
            読み落とした伝票を追加
          </button>
        )}
      </section>

      {done && !result?.executed && (
        <p className="rounded border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
          この読み取り結果は取り込み済みです。
          <Link href="/receipt-vouchers" className="ml-2 text-blue-600 hover:underline">
            入金伝票を見る
          </Link>
        </p>
      )}

      {!done && (
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => run(previewScanImport)}
            disabled={pending}
            className="rounded border border-slate-300 bg-white px-5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {pending && !p ? "確認中..." : "内容を確認"}
          </button>
          {canExecute && (
            <button
              type="button"
              onClick={handleExecute}
              disabled={pending}
              className="rounded bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {pending ? "取り込み中..." : "この内容で取り込む"}
            </button>
          )}
        </div>
      )}

      {result?.message && <p className="rounded bg-red-50 px-4 py-3 text-sm text-red-600">{result.message}</p>}
      {result?.executed && (
        <div className="rounded border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
          取り込みが完了しました。
          <Link href="/receipt-vouchers" className="ml-2 text-blue-600 hover:underline">
            入金伝票を見る
          </Link>
        </div>
      )}

      {p && (
        <>
          {p.errors.length > 0 && (
            <section className="rounded-lg border border-red-200 bg-red-50 p-6">
              <h2 className="mb-2 text-sm font-bold text-red-700">エラー（このままでは取り込めません）</h2>
              <ul className="list-disc space-y-1 pl-5 text-sm text-red-700">
                {p.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </section>
          )}
          <section className="rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="mb-4 text-sm font-bold text-slate-600">{result?.executed ? "取り込んだ内容" : "取り込む内容"}</h2>
            {p.receipts.toImport === 0 && !result?.executed && (
              <p className="mb-4 rounded bg-slate-50 px-3 py-2 text-sm text-slate-600">
                新しく取り込む伝票はありません（すべて取り込み済みか、内容が違うため取り込まない伝票です）。
              </p>
            )}
            <div className="max-w-xl">
              <SideSummary
                label="入金伝票"
                side={p.receipts}
                closedNote="請求更新済みの期間の日付です。このままでは請求書の「今回入金額」に入りません。請求に反映するには、その得意先の請求更新を取り消して、実行し直してください。"
              />
            </div>
          </section>
          {(p.warnings.length > 0 || p.newCustomers.length > 0) && (
            <section className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
              <h2 className="mb-2 font-bold">確認してください</h2>
              <ul className="list-disc space-y-1 pl-5">
                {p.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
                {p.newCustomers.length > 0 && (
                  <li>
                    得意先マスタに無い得意先{p.newCustomers.length}件を旧マスタ（無効）として登録します:{" "}
                    {p.newCustomers.map((c) => `${c.code} ${c.name}`).join("、")}
                  </li>
                )}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
