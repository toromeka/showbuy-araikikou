"use client";

import { useEffect, useRef, useState } from "react";

const num = (s: string | null | undefined) => (s == null || s === "" ? "" : Number(s).toLocaleString(undefined, { maximumFractionDigits: 3 }));
const slash = (d: string) => d.replaceAll("-", "/");

/** 単価の履歴の1行（売上履歴・仕入履歴で共通の形） */
export type PriceHistoryItem = {
  key: string;
  voucher_no: string;
  voucher_date: string;
  partner?: string | null; // 仕入先など（列を出すときだけ）
  product_name: string;
  spec: string | null;
  quantity: string;
  unit: string | null;
  price: string | null; // 選ぶと欄に入る単価
  subPrice?: string | null; // 参考に出す単価（売上履歴の原価など）
  note: string;
};

export type PriceHistoryLabels = { price: string; subPrice?: string; partner?: string };

/**
 * 単価の欄でF8を押したときに開く履歴。↑↓で選び、Enter（またはクリック）でその単価を使う。Escで閉じる。
 */
export function PriceHistoryDialog({
  open,
  title,
  labels,
  loading,
  rows,
  message,
  onSelect,
  onClose,
}: {
  open: boolean;
  title: string;
  labels: PriceHistoryLabels;
  loading: boolean;
  rows: PriceHistoryItem[];
  message: string | null; // 得意先・商品が未入力などで探せないとき
  onSelect: (row: PriceHistoryItem) => void;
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

  const cols = 5 + (labels.partner ? 1 : 0) + (labels.subPrice ? 1 : 0) + 1;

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
          <div className="mt-1 text-xs text-slate-500">↑↓で選んでEnter（またはクリック）で、その{labels.price}を入れます。新しい順に最大50件。</div>
        </div>
        <div className="max-h-96 overflow-y-auto">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">日付</th>
                <th className="px-3 py-2 font-medium">伝票番号</th>
                {labels.partner && <th className="px-3 py-2 font-medium">{labels.partner}</th>}
                <th className="px-3 py-2 font-medium">商品名・規格</th>
                <th className="px-3 py-2 text-right font-medium">数量</th>
                <th className="px-3 py-2 text-right font-medium">{labels.price}</th>
                {labels.subPrice && <th className="px-3 py-2 text-right font-medium">{labels.subPrice}</th>}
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
                  {labels.partner && <td className="px-3 py-2 text-xs">{r.partner}</td>}
                  <td className="px-3 py-2">
                    {r.product_name}
                    {r.spec && <span className="ml-1 text-xs text-slate-500">{r.spec}</span>}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {num(r.quantity)}
                    {r.unit ? ` ${r.unit}` : ""}
                  </td>
                  <td className="px-3 py-2 text-right font-semibold">{num(r.price)}</td>
                  {labels.subPrice && <td className="px-3 py-2 text-right text-slate-500">{num(r.subPrice)}</td>}
                  <td className="px-3 py-2 text-xs text-slate-500">{r.note}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={cols} className="px-3 py-6 text-center text-xs text-slate-400">
                    {loading ? "探しています..." : (message ?? "履歴はありません。")}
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

/**
 * 単価の入力欄。F8（または欄の下の「履歴」）で履歴を開き、選んだ単価を入れる。
 * load は、探せないとき（得意先・商品が未入力など）は message を返す。
 */
export function PriceHistoryInput({
  value,
  onChange,
  ariaLabel,
  title,
  labels,
  load,
  hint,
}: {
  value: string;
  onChange: (v: string) => void;
  ariaLabel: string;
  title: string;
  labels: PriceHistoryLabels;
  load: () => Promise<{ rows?: PriceHistoryItem[]; message?: string }>;
  hint: string; // 欄にマウスを乗せたときの説明
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<PriceHistoryItem[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);

  async function show() {
    setRows([]);
    setMessage(null);
    setOpen(true);
    setLoading(true);
    try {
      const r = await load();
      setRows(r.rows ?? []);
      setMessage(r.message ?? null);
    } finally {
      setLoading(false);
    }
  }

  function close() {
    setOpen(false);
    setTimeout(() => ref.current?.focus(), 0);
  }

  return (
    <>
      <input
        ref={ref}
        type="number"
        step="0.01"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "F8") {
            e.preventDefault();
            void show();
          }
        }}
        title={hint}
        aria-label={ariaLabel}
        className="input"
      />
      {/* スマホ・タブレットにはF8キーが無いため、押して開くこともできる */}
      <button type="button" onClick={show} className="mt-0.5 text-xs text-blue-600 hover:underline" title={`${hint}（F8）`}>
        履歴
      </button>
      <PriceHistoryDialog
        open={open}
        title={title}
        labels={labels}
        loading={loading}
        rows={rows}
        message={message}
        onSelect={(r) => {
          onChange(r.price ?? "");
          close();
        }}
        onClose={close}
      />
    </>
  );
}
