"use client";

import { useEffect, useRef, useState } from "react";
import { suggestUnits, type UnitSource, type UnitSuggestion } from "@/lib/actions/units";

const UNIT_MAX = 10; // 明細の単位の列の長さ

const SOURCE_LABEL: Record<UnitSource, string> = {
  master: "商品マスタ",
  product: "この商品",
  spec: "同じ規格",
  similar: "似た商品名",
  frequent: "よく使う",
  unit_master: "単位マスタ",
};
const SOURCE_COLOR: Record<UnitSource, string> = {
  master: "bg-blue-100 text-blue-700",
  product: "bg-green-100 text-green-700",
  spec: "bg-teal-100 text-teal-700",
  similar: "bg-amber-100 text-amber-700",
  frequent: "bg-slate-100 text-slate-600",
  unit_master: "bg-slate-100 text-slate-500",
};

const slash = (d: string) => d.replaceAll("-", "/");

/**
 * 明細の単位の入力欄。F8（または欄の下の「一覧」）で単位の候補を出す。
 * 候補は、その明細の商品・規格・品名に合わせて、使ったことのある単位が上に来る（suggestUnits）。
 */
export function UnitInput({
  value,
  onChange,
  productCode,
  productName,
  spec,
  className,
  inputProps,
}: {
  value: string;
  onChange: (v: string) => void;
  productCode: string;
  productName: string;
  spec: string;
  className?: string;
  inputProps?: Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onKeyDown" | "className">;
}) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function close() {
    setOpen(false);
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  return (
    <>
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "F8") {
            e.preventDefault();
            setOpen(true);
          }
        }}
        maxLength={UNIT_MAX}
        aria-label="単位"
        title="F8で単位の一覧"
        className={className ?? "input"}
        {...inputProps}
      />
      <button type="button" onClick={() => setOpen(true)} className="mt-0.5 text-xs text-blue-600 hover:underline" title="単位の一覧（F8）">
        一覧
      </button>
      {open && (
        <UnitDialog
          context={{ productCode, productName, spec }}
          onSelect={(u) => {
            onChange(u.slice(0, UNIT_MAX));
            close();
          }}
          onClose={close}
        />
      )}
    </>
  );
}

function UnitDialog({
  context,
  onSelect,
  onClose,
}: {
  context: { productCode: string; productName: string; spec: string };
  onSelect: (unit: string) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<UnitSuggestion[] | null>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLTableSectionElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    let alive = true;
    suggestUnits(context).then((r) => alive && setItems(r));
    return () => {
      alive = false;
    };
    // 開いたときに1回だけ探す
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const q = query.trim();
  const shown = (items ?? []).filter((i) => !q || i.unit.includes(q));
  const current = Math.min(index, Math.max(shown.length - 1, 0));

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex(Math.min(current + 1, shown.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex(Math.max(current - 1, 0));
    } else if (e.key === "Enter") {
      // フォームの中に描画されるため、Enterでの誤送信を防ぐ
      e.preventDefault();
      if (shown[current]) onSelect(shown[current].unit);
      else if (q) onSelect(q); // 一覧に無い単位はそのまま入れる
    }
  }

  const what = [context.productName.trim(), context.spec.trim()].filter(Boolean).join(" ");

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-24" onMouseDown={onClose} data-testid="unit-dialog">
      <div className="w-full max-w-lg rounded-lg bg-white shadow-xl" onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="border-b border-slate-200 p-4">
          <div className="text-sm font-bold text-slate-700">単位の一覧{what ? `（${what}）` : ""}</div>
          <div className="mt-1 mb-2 text-xs text-slate-500">
            この商品・規格・似た品名で使ったことのある単位が上に出ます。↑↓とEnter（またはクリック）で選びます。一覧に無い単位は入力してEnterで入れられます。
          </div>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            placeholder="単位で絞り込み"
            className="input"
            data-testid="unit-dialog-input"
          />
        </div>
        <div className="max-h-80 overflow-y-auto">
          <table className="w-full text-left text-sm">
            <tbody ref={listRef}>
              {shown.map((u, i) => (
                <tr
                  key={u.unit}
                  data-index={i}
                  className={`cursor-pointer border-t border-slate-100 ${i === current ? "bg-blue-100" : "hover:bg-blue-50"}`}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => onSelect(u.unit)}
                >
                  <td className="w-24 px-3 py-1.5 font-semibold text-slate-800">{u.unit}</td>
                  <td className="px-3 py-1.5">
                    <span className={`rounded px-1.5 py-0.5 text-[11px] ${SOURCE_COLOR[u.source]}`}>{SOURCE_LABEL[u.source]}</span>
                  </td>
                  <td className="px-3 py-1.5 text-right text-xs text-slate-500">
                    {u.count > 0 && `${u.count.toLocaleString()}回`}
                    {u.last_used && u.source !== "frequent" && `（最終 ${slash(u.last_used)}）`}
                  </td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-3 py-6 text-center text-xs text-slate-400">
                    {items === null ? "探しています..." : q ? `一覧にありません。Enterで「${q.slice(0, UNIT_MAX)}」を入れます。` : "使ったことのある単位がありません。"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="flex justify-end border-t border-slate-200 p-3">
          <button type="button" onClick={onClose} className="rounded px-4 py-1.5 text-sm text-slate-500 hover:bg-slate-100">
            閉じる（Esc）
          </button>
        </div>
      </div>
    </div>
  );
}
