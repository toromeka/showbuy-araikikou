"use client";

import { PriceHistoryInput } from "@/components/PriceHistoryDialog";
import { DraftBanner, useFormDraft } from "@/components/FormDraft";
import { handleLineEnter, useAddLineAndFocus } from "@/lib/form-enter";
import { halfWidthFormHandlers } from "@/lib/halfwidth";
import { UnitInput } from "@/components/UnitInput";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  createPurchaseVoucher,
  updatePurchaseVoucher,
  searchPurchaseProducts,
  searchPurchasePriceHistory,
  type PurchaseProductSearchResult,
  type PurchaseVoucherInput,
} from "@/lib/actions/purchase-vouchers";
import { registerScanDraftAction } from "@/lib/actions/scan-import";
import { SearchButton, SearchDialog, openOnF8 } from "@/components/SearchDialog";
import { ClosingNotice } from "@/components/ClosingNotice";
import { ProductCodeInput } from "@/components/ProductCodeInput";
import { HANDWRITE_PRODUCT_CODE } from "@/lib/product-codes";

type SupplierOption = { code: string; name1: string; staff_code: string | null; rounding_method: number | null };
type StaffOption = { code: string; name: string };
type TaxRateRow = { starts_on: string; rate: string };

export type LineState = {
  key: string;
  product_code: string;
  product_name: string;
  spec: string;
  unit: string;
  category: string;
  quantity: string;
  cost_price: string;
  note: string;
};

export function emptyLine(): LineState {
  return {
    key: Math.random().toString(36).slice(2),
    product_code: "",
    product_name: "",
    spec: "",
    unit: "",
    category: "",
    quantity: "1",
    cost_price: "",
    note: "",
  };
}

export function PurchaseVoucherForm({
  initialVoucherDate,
  mode,
  voucherId,
  suppliers,
  staffOptions,
  taxRates,
  defaults,
  scanDraft,
}: {
  mode: "create" | "edit";
  voucherId?: string;
  suppliers: SupplierOption[];
  staffOptions: StaffOption[];
  taxRates: TaxRateRow[];
  // 新規登録で続けて入力するときの伝票日付の初期値（前に保存した伝票の日付）
  initialVoucherDate?: string;
  defaults?: {
    supplier_code: string;
    voucher_date: string;
    staff_code: string | null;
    remarks: string | null;
    lines: LineState[];
  };
  // スキャンした仕入伝票の取り込み（/scan-import/[id]）の確認画面として使う場合。保存すると下書きを「登録済み」にする
  scanDraft?: {
    id: string;
    importNo: string;
    supplierVoucherNo: string | null;
    printed: { subtotal: number | null; tax: number | null; total: number | null };
  };
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const [supplierCode, setSupplierCode] = useState(defaults?.supplier_code ?? "");
  const [voucherDate, setVoucherDate] = useState(
    defaults?.voucher_date ?? initialVoucherDate ?? new Date().toISOString().slice(0, 10),
  );
  const [staffCode, setStaffCode] = useState(defaults?.staff_code ?? "");
  const [remarks, setRemarks] = useState(defaults?.remarks ?? "");
  const [lines, setLines] = useState<LineState[]>(defaults?.lines?.length ? defaults.lines : [emptyLine()]);
  const [supplierDialogOpen, setSupplierDialogOpen] = useState(false);
  const [supplierVoucherNo, setSupplierVoucherNo] = useState(scanDraft?.supplierVoucherNo ?? "");

  const selectedSupplier = suppliers.find((s) => s.code === supplierCode);

  // 仕入先を選んだら、担当者が未設定なら仕入先の既定担当者を自動セット
  function handleSupplierChange(code: string) {
    setSupplierCode(code);
    const s = suppliers.find((x) => x.code === code);
    if (s?.staff_code && !staffCode) setStaffCode(s.staff_code);
  }

  const effectiveTaxRate = useMemo(() => {
    const sorted = [...taxRates].sort((a, b) => (a.starts_on < b.starts_on ? 1 : -1));
    const applicable = sorted.find((t) => t.starts_on <= voucherDate);
    return applicable ? Number(applicable.rate) : 10;
  }, [taxRates, voucherDate]);

  const roundingMethod = selectedSupplier?.rounding_method ?? 0;

  function roundByMethod(v: number): number {
    if (roundingMethod === 1) return Math.floor(v);
    if (roundingMethod === 2) return Math.ceil(v);
    return Math.round(v);
  }

  const totals = useMemo(() => {
    let subtotal = 0;
    for (const l of lines) {
      if (!l.product_name.trim() || !Number(l.quantity)) continue;
      const qty = Number(l.quantity) || 0;
      const costPrice = Number(l.cost_price) || 0;
      subtotal += qty * costPrice;
    }
    const tax = roundByMethod(subtotal * (effectiveTaxRate / 100));
    return { subtotal, tax, total: subtotal + tax };
  }, [lines, effectiveTaxRate, roundingMethod]);

  function updateLine(key: string, patch: Partial<LineState>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function removeLine(key: string) {
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : prev));
  }

  // Enterでのカーソルの順番: 仕入先 → 明細の商品コード → 商品名 → 単位 → 数量 → 仕入単価 → 備考 →
  // 次の明細行の商品コード（最後の行なら行を1つ足す）。伝票日付・担当者・規格などはクリックやTabで入る
  const addLineAndFocus = useAddLineAndFocus(lines.length, addLine);
  function handlePurchaseEnter(e: React.KeyboardEvent<HTMLFormElement>) {
    handleLineEnter(e, PURCHASE_LINE_ENTER_ORDER, (i) => !lines[i]?.product_code.trim() && !lines[i]?.product_name.trim(), addLineAndFocus);
  }

  function addLine() {
    setLines((prev) => [...prev, emptyLine()]);
  }

  // 入力途中の内容をこのブラウザに自動保存し、エラーで読み込み直したときなどに「戻す」で戻せるようにする
  const draft = useFormDraft(
    scanDraft ? null : mode === "create" ? "draft:purchase:new" : `draft:purchase:edit:${voucherId}`,
    { supplierCode, voucherDate, staffCode, remarks, lines },
    (d) => {
      setSupplierCode(d.supplierCode);
      setVoucherDate(d.voucherDate);
      setStaffCode(d.staffCode);
      setRemarks(d.remarks);
      // 明細の行の部品を作り直すため、行の目印は新しくする
      setLines(d.lines.map((l) => ({ ...l, key: emptyLine().key })));
    },
  );

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const input: PurchaseVoucherInput = {
      supplier_code: supplierCode,
      voucher_date: voucherDate,
      staff_code: staffCode || null,
      remarks: remarks || null,
      lines: lines.map((l) => ({
        product_code: l.product_code || null,
        product_name: l.product_name,
        spec: l.spec || null,
        unit: l.unit || null,
        category: l.category || null,
        quantity: Number(l.quantity) || 0,
        cost_price: l.cost_price === "" ? null : Number(l.cost_price),
        note: l.note || null,
      })),
    };

    startTransition(async () => {
      const result = scanDraft
        ? await registerScanDraftAction(scanDraft.id, input, supplierVoucherNo || null)
        : mode === "create"
          ? await createPurchaseVoucher(input)
          : await updatePurchaseVoucher(voucherId!, input);
      if (result.error) {
        setError(result.error);
        return;
      }
      if (scanDraft) {
        router.push(`/scan-import/${scanDraft.id}`);
        router.refresh();
        return;
      }
      // 新規は保存したらすぐ次の伝票の入力画面へ（保存した伝票は画面の上のお知らせから開ける）。編集は伝票の画面へ
      draft.clear();
      router.push(mode === "create" ? `/purchase-vouchers/new?saved=${result.id}&date=${voucherDate}` : `/purchase-vouchers/${result.id}`);
    });
  }

  return (
    <form onSubmit={handleSubmit} onKeyDown={handlePurchaseEnter} {...halfWidthFormHandlers} className="space-y-6">
      {draft.pending && <DraftBanner at={draft.pending.at} onRestore={draft.restore} onDiscard={draft.discard} />}
      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">仕入先（F8で検索）</span>
            <div className="flex gap-1">
              <input
                value={supplierCode}
                onChange={(e) => handleSupplierChange(e.target.value)}
                onKeyDown={openOnF8(() => setSupplierDialogOpen(true))}
                placeholder="コード入力 or F8で検索"
                data-halfwidth
                data-nav="customer"
                autoFocus={mode === "create"}
                required
                className="input min-w-0 flex-1"
              />
              <SearchButton onClick={() => setSupplierDialogOpen(true)} />
            </div>
            <span className="mt-1 block truncate text-xs text-slate-500">
              {supplierCode ? (selectedSupplier ? selectedSupplier.name1 : "該当する仕入先が見つかりません") : ""}
            </span>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">伝票日付</span>
            <input
              type="date"
              value={voucherDate}
              onChange={(e) => setVoucherDate(e.target.value)}
              required
              className="input"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">担当者</span>
            <select value={staffCode} onChange={(e) => setStaffCode(e.target.value)} className="input">
              <option value="">（未設定）</option>
              {staffOptions.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} - {s.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {scanDraft && (
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <span className="mb-1 block text-xs font-medium text-slate-600">取込番号</span>
              <span className="block py-1.5 font-mono text-sm text-slate-800">{scanDraft.importNo}</span>
            </div>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">先方の伝票番号</span>
              <input
                value={supplierVoucherNo}
                onChange={(e) => setSupplierVoucherNo(e.target.value)}
                maxLength={40}
                name="supplier_voucher_no"
                className="input"
              />
            </label>
          </div>
        )}
        <label className="mt-4 block">
          <span className="mb-1 block text-xs font-medium text-slate-600">摘要</span>
          <input value={remarks} onChange={(e) => setRemarks(e.target.value)} className="input" />
        </label>
        <p className="mt-2 text-xs text-slate-400">
          適用消費税率: {effectiveTaxRate}%（伝票日付に応じて自動判定されます）
        </p>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="mb-4 text-sm font-bold text-slate-600">明細</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1020px] text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="w-32 pb-2">商品コード</th>
                <th className="w-56 pb-2">商品名（入力で候補検索）</th>
                <th className="w-32 pb-2">規格</th>
                <th className="w-16 pb-2">単位</th>
                <th className="w-20 pb-2">数量</th>
                <th className="w-24 pb-2">仕入単価</th>
                <th className="w-28 pb-2 text-right">仕入金額</th>
                <th className="w-32 pb-2">備考</th>
                <th className="w-8 pb-2"></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <LineRow key={line.key} line={line} supplierCode={supplierCode} supplierName={selectedSupplier?.name1 ?? ""} onChange={updateLine} onRemove={removeLine} />
              ))}
            </tbody>
          </table>
        </div>
        <button
          type="button"
          onClick={addLine}
          className="mt-3 rounded border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
        >
          + 明細行を追加
        </button>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <dl className="grid grid-cols-2 gap-y-2 text-sm sm:grid-cols-4">
          <dt className="text-slate-500">仕入金額</dt>
          <dd className="text-slate-800">{Math.round(totals.subtotal).toLocaleString()}</dd>
          <dt className="text-slate-500">消費税額</dt>
          <dd className="text-slate-800">{Math.round(totals.tax).toLocaleString()}</dd>
          <dt className="font-semibold text-slate-600">合計</dt>
          <dd className="font-semibold text-slate-900">{Math.round(totals.total).toLocaleString()}</dd>
        </dl>
        {scanDraft && <PrintedTotalsCheck printed={scanDraft.printed} totals={totals} />}
      </section>

      <ClosingNotice kind="supplier" code={supplierCode} voucherDate={voucherDate} />

      {error && <p className="rounded bg-red-50 px-4 py-3 text-sm text-red-600">{error}</p>}

      <div className="flex gap-3">
        <button
          type="submit"
          disabled={isPending}
          className="rounded bg-blue-600 px-6 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {isPending ? "保存中..." : scanDraft ? "この内容で仕入伝票を登録" : "保存"}
        </button>
        <a
          href={scanDraft ? "/scan-import" : "/purchase-vouchers"}
          className="rounded px-6 py-2 text-sm text-slate-500 hover:bg-slate-100"
        >
          {scanDraft ? "一覧へ戻る" : "キャンセル"}
        </a>
      </div>

      <SearchDialog
        open={supplierDialogOpen}
        title="仕入先検索"
        items={suppliers}
        filterFn={(s, q) => {
          const qq = q.toLowerCase();
          return s.code.toLowerCase().includes(qq) || s.name1.toLowerCase().includes(qq);
        }}
        getKey={(s) => s.code}
        columns={[
          { header: "コード", render: (s) => s.code, className: "font-mono text-slate-500" },
          { header: "仕入先名", render: (s) => s.name1 },
        ]}
        onSelect={(s) => {
          handleSupplierChange(s.code);
          setSupplierDialogOpen(false);
        }}
        onClose={() => setSupplierDialogOpen(false)}
        placeholder="仕入先コード or 仕入先名で検索"
      />
    </form>
  );
}

const PURCHASE_LINE_ENTER_ORDER = ["商品コード", "商品名", "単位", "数量", "仕入単価", "備考"];

function LineRow({
  line,
  supplierCode,
  supplierName,
  onChange,
  onRemove,
}: {
  line: LineState;
  supplierCode: string;
  supplierName: string;
  onChange: (key: string, patch: Partial<LineState>) => void;
  onRemove: (key: string) => void;
}) {
  const [query, setQuery] = useState(line.product_name);
  const [results, setResults] = useState<PurchaseProductSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setQuery(line.product_name);
  }, [line.product_name]);

  function handleQueryChange(v: string) {
    setQuery(v);
    // 商品コードが入っている行（手打ち用コード「1」を含む）は品名を書き換えるだけで、候補検索はしない
    onChange(line.key, { product_name: v });
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (line.product_code || v.trim().length === 0) {
      setResults([]);
      setOpen(false);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      const r = await searchPurchaseProducts(v);
      setResults(r);
      setOpen(r.length > 0);
    }, 300);
  }

  function selectProduct(p: PurchaseProductSearchResult) {
    if (p.code === HANDWRITE_PRODUCT_CODE) {
      // 手打ち用コードはマスタの仮の名前（手打ち商品）を使わず、品名は利用者が入力する
      onChange(line.key, { product_code: p.code });
      setOpen(false);
      return;
    }
    onChange(line.key, {
      product_code: p.code,
      product_name: p.name,
      spec: p.spec ?? "",
      unit: p.unit_code ?? "",
      cost_price: p.standard_cost ?? "",
    });
    setQuery(p.name);
    setOpen(false);
  }

  const qty = Number(line.quantity) || 0;
  const costPrice = Number(line.cost_price) || 0;
  const costAmount = qty * costPrice;

  return (
    <tr className="border-t border-slate-100 align-top" data-line={line.key}>
      <td className="py-1 pr-2">
        <ProductCodeInput
          code={line.product_code}
          onCodeChange={(c) => onChange(line.key, { product_code: c })}
          onResolved={selectProduct}
          priceColumn="cost"
        />
      </td>
      <td className="relative py-1 pr-2">
        <div className="flex gap-1">
          <input
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            onFocus={() => results.length > 0 && setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={openOnF8(() => setDialogOpen(true))}
            aria-label="商品名"
            placeholder={
              line.product_code === HANDWRITE_PRODUCT_CODE ? "品名を入力" : "商品名 or コードで検索（F8で検索ダイアログ）"
            }
            className="input min-w-0 flex-1"
          />
          <SearchButton onClick={() => setDialogOpen(true)} />
        </div>
        {open && (
          <ul className="absolute z-10 mt-1 max-h-56 w-80 overflow-y-auto rounded border border-slate-200 bg-white shadow-lg">
            {results.map((p) => (
              <li key={p.code}>
                <button
                  type="button"
                  onMouseDown={() => selectProduct(p)}
                  className="block w-full px-3 py-2 text-left text-xs hover:bg-blue-50"
                >
                  <span className="font-mono text-slate-400">{p.code}</span> {p.name}
                  {p.spec ? ` (${p.spec})` : ""}
                </button>
              </li>
            ))}
          </ul>
        )}
        <SearchDialog
          open={dialogOpen}
          title="商品検索"
          fetchResults={searchPurchaseProducts}
          getKey={(p) => p.code}
          columns={[
            { header: "コード", render: (p) => p.code, className: "font-mono text-slate-500" },
            { header: "商品名", render: (p) => p.name },
            { header: "規格", render: (p) => p.spec ?? "" },
            { header: "標準仕入単価", render: (p) => p.standard_cost ?? "", className: "text-right" },
          ]}
          onSelect={(p) => {
            selectProduct(p);
            setDialogOpen(false);
          }}
          onClose={() => setDialogOpen(false)}
          placeholder="商品コード or 商品名で検索"
        />
      </td>
      <td className="py-1 pr-2">
        <input
          value={line.spec}
          onChange={(e) => onChange(line.key, { spec: e.target.value })}
          aria-label="規格"
          className="input"
        />
      </td>
      <td className="py-1 pr-2">
        <UnitInput
          value={line.unit}
          onChange={(v) => onChange(line.key, { unit: v })}
          productCode={line.product_code}
          productName={line.product_name}
          spec={line.spec}
        />
      </td>
      <td className="py-1 pr-2">
        <input
          type="number"
          step="0.001"
          value={line.quantity}
          onChange={(e) => onChange(line.key, { quantity: e.target.value })}
          aria-label="数量"
          className="input"
        />
      </td>
      <td className="py-1 pr-2">
        {/* F8（または「履歴」）でこの仕入先からこの商品を仕入れた履歴 */}
        <PriceHistoryInput
          value={line.cost_price}
          onChange={(v) => onChange(line.key, { cost_price: v })}
          ariaLabel="仕入単価"
          hint="F8でこの仕入先からの仕入履歴"
          title={`仕入履歴: ${supplierName || supplierCode} ／ ${line.product_name || line.product_code}`}
          labels={{ price: "仕入単価" }}
          load={async () =>
            supplierCode.trim()
              ? searchPurchasePriceHistory(supplierCode, line.product_code, line.product_name)
              : { message: "先に仕入先を入力してください。" }
          }
        />
      </td>
      <td className="py-2 pr-2 text-right text-slate-700">{Math.round(costAmount).toLocaleString()}</td>
      <td className="py-1 pr-2">
        <input
          value={line.note}
          onChange={(e) => onChange(line.key, { note: e.target.value })}
          aria-label="備考"
          className="input"
        />
      </td>
      <td className="py-1 text-center">
        <button
          type="button"
          onClick={() => onRemove(line.key)}
          className="text-slate-400 hover:text-red-600"
          title="この行を削除"
        >
          ×
        </button>
      </td>
    </tr>
  );
}

// スキャンした伝票に印字された金額と、明細から計算した金額を見比べる（読み取りの誤りや明細の漏れに気づくため）
function PrintedTotalsCheck({
  printed,
  totals,
}: {
  printed: { subtotal: number | null; tax: number | null; total: number | null };
  totals: { subtotal: number; tax: number; total: number };
}) {
  const rows = [
    { label: "仕入金額", printed: printed.subtotal, calc: totals.subtotal },
    { label: "消費税額", printed: printed.tax, calc: totals.tax },
    { label: "合計", printed: printed.total, calc: totals.total },
  ].filter((r) => r.printed !== null);
  if (rows.length === 0) {
    return <p className="mt-3 text-xs text-slate-500">伝票に印字された合計金額は読み取れませんでした。原本と見比べてください。</p>;
  }
  return (
    <div className="mt-4 rounded bg-slate-50 p-3 text-xs" data-testid="printed-totals">
      <p className="mb-1 font-semibold text-slate-600">伝票に印字された金額との照合</p>
      <ul className="space-y-0.5">
        {rows.map((r) => {
          const diff = Math.round(r.calc) - Math.round(r.printed!);
          return (
            <li key={r.label} className={diff === 0 ? "text-green-700" : "font-semibold text-red-700"}>
              {r.label}: 伝票 {Math.round(r.printed!).toLocaleString()} ／ 計算 {Math.round(r.calc).toLocaleString()}
              {diff === 0 ? "（一致）" : `（差 ${diff > 0 ? "+" : ""}${diff.toLocaleString()}）`}
            </li>
          );
        })}
      </ul>
      {rows.some((r) => Math.round(r.calc) !== Math.round(r.printed!)) && (
        <p className="mt-1 text-slate-500">
          金額が合わない場合は、明細の数量・単価の読み違いや行の漏れがないか確認してください。消費税だけが違う場合は、仕入先の端数処理の違いのこともあります。
        </p>
      )}
    </div>
  );
}
