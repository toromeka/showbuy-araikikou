"use client";

import { useEffect, useRef, useState } from "react";
import type { SalesPriceHistoryRow } from "@/lib/actions/sales-vouchers";

const num = (s: string | null) => (s == null || s === "" ? "" : Number(s).toLocaleString(undefined, { maximumFractionDigits: 3 }));
const slash = (d: string) => d.replaceAll("-", "/");

/**
 * 売上伝票の単価の欄でF8を押したときに開く、その得意先へのその商品の売上履歴。
 * ↑↓で選び、Enter（またはクリック）でその単価を使う。Escで閉じる。
 */
export function PriceHistoryDialog({
  open,
  title,
  loading,
  rows,
  message,
  onSelect,
  onClose,
}: {
  open: boolean;
  title: string;
  loading: boolean;
  rows: SalesPriceHistoryRow[];
  message: string | null; // 得意先・商品が未入力などで探せないとき
  onSelect: (row: SalesPriceHistoryRow) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [wasOpen, setWasOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setIndex(0);
  }

  useEffect(() => {
    if (open) boxRef.current?.focus();
  }, [open, loading]);

  if (!open) return null;

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => Math.min(i + 1, rows.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (rows[index]) onSelect(rows[index]);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-24" onMouseDown={onClose} data-testid="price-history-dialog">
      <div
        ref={boxRef}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="w-full max-w-4xl rounded-lg bg-white shadow-xl outline-none"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="border-b border-slate-200 p-4">
          <div className="text-sm font-bold text-slate-700">{title}</div>
          <div className="mt-1 text-xs text-slate-500">↑↓で選んでEnter（またはクリック）で、その単価を入れます。新しい順に最大50件。</div>
        </div>
        <div className="max-h-96 overflow-y-auto">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">日付</th>
                <th className="px-3 py-2 font-medium">伝票番号</th>
                <th className="px-3 py-2 font-medium">商品名・規格</th>
                <th className="px-3 py-2 text-right font-medium">数量</th>
                <th className="px-3 py-2 text-right font-medium">売上単価</th>
                <th className="px-3 py-2 text-right font-medium">原価単価</th>
                <th className="px-3 py-2 font-medium">備考</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr
                  key={r.key}
                  className={`cursor-pointer border-t border-slate-100 ${i === index ? "bg-blue-100" : "hover:bg-blue-50"}`}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => onSelect(r)}
                >
                  <td className="px-3 py-2 whitespace-nowrap">{slash(r.voucher_date)}</td>
                  <td className="px-3 py-2 font-mono text-slate-500">{r.voucher_no}</td>
                  <td className="px-3 py-2">
                    {r.product_name}
                    {r.spec && <span className="ml-1 text-xs text-slate-500">{r.spec}</span>}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {num(r.quantity)}
                    {r.unit ? ` ${r.unit}` : ""}
                  </td>
                  <td className="px-3 py-2 text-right font-semibold">{num(r.sale_price)}</td>
                  <td className="px-3 py-2 text-right text-slate-500">{num(r.cost_price)}</td>
                  <td className="px-3 py-2 text-xs text-slate-500">{r.note}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-xs text-slate-400">
                    {loading ? "探しています..." : (message ?? "この得意先にこの商品を売った履歴はありません。")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 p-3">
          <button type="button" onClick={onClose} className="rounded px-4 py-1.5 text-sm text-slate-500 hover:bg-slate-100">
            閉じる（Esc）
          </button>
        </div>
      </div>
    </div>
  );
}
