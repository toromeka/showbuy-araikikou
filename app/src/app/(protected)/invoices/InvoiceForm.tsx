"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { SearchButton, SearchDialog, openOnF8 } from "@/components/SearchDialog";
import { kanaVariants } from "@/lib/kana";

export type InvoiceCustomerOption = {
  code: string;
  name: string;
  kana: string;
  closingLabel: string; // 締日（子の得意先は請求先の締日）
  billTo: string | null; // 請求先が別の得意先のとき「コード 名前」
};

type Props = {
  customers: InvoiceCustomerOption[];
  customerCode: string;
  month: string; // YYYY-MM
  thisMonth: string;
};

const MONTH_BTN =
  "rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50";

function shiftMonth(month: string, diff: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + diff, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// 得意先と月を選ぶ。得意先を選んだ（コードが一致した）とき・月を変えたときに、すぐ請求書を表示し直す
export function InvoiceForm({ customers, customerCode, month, thisMonth }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [code, setCode] = useState(customerCode);
  const [ym, setYm] = useState(month);
  const [dialogOpen, setDialogOpen] = useState(false);
  const selected = customers.find((c) => c.code === code);

  function show(nextCode: string, nextMonth: string) {
    setYm(nextMonth);
    if (!nextCode) return;
    startTransition(() => router.push(`/invoices?customer=${encodeURIComponent(nextCode)}&month=${nextMonth}`));
  }

  function handleCodeChange(v: string) {
    setCode(v);
    if (customers.some((c) => c.code === v)) show(v, ym);
  }

  // 「表示」（Enter）。数字だけなら4桁に0埋めして探す（「6」→「0006」）
  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const v = code.trim();
    const padded = /^\d{1,3}$/.test(v) ? v.padStart(4, "0") : v;
    const next = customers.some((c) => c.code === padded) ? padded : v;
    setCode(next);
    show(next, ym);
  }

  return (
    <form onSubmit={handleSubmit} className="rounded-lg border border-slate-200 bg-white p-6">
      <div className="flex flex-wrap items-start gap-6">
        <label className="block w-72 max-w-full">
          <span className="mb-1 block text-xs font-medium text-slate-600">得意先（F8で検索）</span>
          <div className="flex gap-1">
            <input
              name="customer"
              value={code}
              onChange={(e) => handleCodeChange(e.target.value)}
              onKeyDown={openOnF8(() => setDialogOpen(true))}
              placeholder="コード入力 or F8で検索"
              autoComplete="off"
              className="input min-w-0 flex-1"
            />
            <SearchButton onClick={() => setDialogOpen(true)} />
          </div>
          <span className="mt-1 block text-xs text-slate-500" data-testid="customer-info">
            {code &&
              (selected ? (
                <>
                  <span className="block truncate">{selected.name}</span>
                  <span className="block">
                    締日: <span className="font-semibold text-slate-700">{selected.closingLabel}</span>
                    {selected.billTo && `（請求先: ${selected.billTo}）`}
                  </span>
                </>
              ) : (
                "該当する得意先が見つかりません"
              ))}
          </span>
        </label>

        <div>
          <span className="mb-1 block text-xs font-medium text-slate-600">請求する月</span>
          <div className="flex flex-wrap items-center gap-1">
            <button type="button" onClick={() => show(code, shiftMonth(ym, -1))} className={MONTH_BTN} aria-label="前月">
              ◀ 前月
            </button>
            <input
              type="month"
              name="month"
              value={ym}
              onChange={(e) => (/^\d{4}-\d{2}$/.test(e.target.value) ? show(code, e.target.value) : setYm(e.target.value))}
              className="input w-40"
              aria-label="請求する月"
            />
            <button type="button" onClick={() => show(code, shiftMonth(ym, 1))} className={MONTH_BTN} aria-label="翌月">
              翌月 ▶
            </button>
            <button type="button" onClick={() => show(code, thisMonth)} disabled={ym === thisMonth} className={MONTH_BTN}>
              当月
            </button>
          </div>
        </div>

        <div className="self-end pb-0.5">
          <button type="submit" disabled={pending} className="rounded bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
            {pending ? "表示中..." : "表示"}
          </button>
        </div>
      </div>

      <SearchDialog
        open={dialogOpen}
        title="得意先検索"
        items={customers}
        filterFn={(c, q) => {
          const qq = q.toLowerCase();
          return c.code.toLowerCase().includes(qq) || kanaVariants(q).some((v) => c.name.includes(v) || c.kana.includes(v)) || c.name.toLowerCase().includes(qq);
        }}
        getKey={(c) => c.code}
        columns={[
          { header: "コード", render: (c) => c.code, className: "font-mono text-slate-500" },
          { header: "得意先名", render: (c) => c.name },
          { header: "締日", render: (c) => c.closingLabel, className: "whitespace-nowrap text-slate-500" },
        ]}
        onSelect={(c) => {
          setDialogOpen(false);
          setCode(c.code);
          show(c.code, ym);
        }}
        onClose={() => setDialogOpen(false)}
        placeholder="得意先コード or 得意先名で検索"
      />
    </form>
  );
}
