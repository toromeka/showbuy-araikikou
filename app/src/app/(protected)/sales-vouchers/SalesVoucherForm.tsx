"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  createSalesVoucher,
  updateSalesVoucher,
  searchProducts,
  searchSalesPriceHistory,
  getQuotationForSales,
  type ProductSearchResult,
  type SalesPriceHistoryRow,
  type SalesVoucherInput,
} from "@/lib/actions/sales-vouchers";
import { SearchButton, SearchDialog, openOnF8 } from "@/components/SearchDialog";
import { PriceHistoryDialog } from "@/components/PriceHistoryDialog";
import { UnitInput } from "@/components/UnitInput";
import { PrintOnSaveCheckbox, printAfterSave, usePrintOnSave } from "@/components/PrintOnSave";
import { handleVoucherEnter } from "@/lib/form-enter";
import { halfWidthFormHandlers } from "@/lib/halfwidth";
import { PrintWidthInput } from "@/components/PrintWidthInput";
import { DELIVERY_NOTE_NAME_MAX, truncateToHalfWidth } from "@/lib/text-width";
import { ClosingNotice } from "@/components/ClosingNotice";
import { ProductCodeInput } from "@/components/ProductCodeInput";
import { HANDWRITE_PRODUCT_CODE } from "@/lib/product-codes";

type CustomerOption = { code: string; name1: string; staff_code: string | null; rounding_method: number | null };
type StaffOption = { code: string; name: string };
type TaxRateRow = { starts_on: string; rate: string };

type LineState = {
  key: string;
  product_code: string;
  product_name: string;
  spec: string;
  unit: string;
  quantity: string;
  cost_price: string;
  sale_price: string;
  note: string;
  note2: string;
};

function emptyLine(): LineState {
  return {
    key: Math.random().toString(36).slice(2),
    product_code: "",
    product_name: "",
    spec: "",
    unit: "",
    quantity: "1",
    cost_price: "",
    sale_price: "",
    note: "",
    note2: "",
  };
}

export function SalesVoucherForm({
  initialVoucherDate,
  mode,
  voucherId,
  customers,
  staffOptions,
  taxRates,
  defaults,
  initialStaffCode,
}: {
  mode: "create" | "edit";
  voucherId?: string;
  customers: CustomerOption[];
  staffOptions: StaffOption[];
  taxRates: TaxRateRow[];
  // 新規登録のときの担当者の初期値（ログインしているユーザーに紐付いた担当者。得意先を選ぶと得意先の担当者に切り替わる）
  initialStaffCode?: string | null;
  // 新規登録で続けて入力するときの伝票日付の初期値（前に保存した伝票の日付）
  initialVoucherDate?: string;
  defaults?: {
    customer_code: string;
    voucher_date: string;
    staff_code: string | null;
    is_cash_sale: boolean;
    remarks: string | null;
    lines: LineState[];
  };
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const [customerCode, setCustomerCode] = useState(defaults?.customer_code ?? "");
  const [voucherDate, setVoucherDate] = useState(
    defaults?.voucher_date ?? initialVoucherDate ?? new Date().toISOString().slice(0, 10),
  );
  const [staffCode, setStaffCode] = useState(defaults?.staff_code ?? initialStaffCode ?? "");
  const [isCashSale, setIsCashSale] = useState(defaults?.is_cash_sale ?? false);
  const [remarks, setRemarks] = useState(defaults?.remarks ?? "");
  const [lines, setLines] = useState<LineState[]>(defaults?.lines?.length ? defaults.lines : [emptyLine()]);
  const [customerDialogOpen, setCustomerDialogOpen] = useState(false);
  const [printOnSave, setPrintOnSave] = usePrintOnSave("delivery_note");

  const selectedCustomer = customers.find((c) => c.code === customerCode);

  // 得意先を選んだら、その得意先に紐付いた担当者に切り替える（得意先に担当者が無ければそのまま）
  function handleCustomerChange(code: string) {
    setCustomerCode(code);
    const c = customers.find((x) => x.code === code);
    if (c?.staff_code && staffOptions.some((st) => st.code === c.staff_code)) setStaffCode(c.staff_code);
  }

  const effectiveTaxRate = useMemo(() => {
    const sorted = [...taxRates].sort((a, b) => (a.starts_on < b.starts_on ? 1 : -1));
    const applicable = sorted.find((t) => t.starts_on <= voucherDate);
    return applicable ? Number(applicable.rate) : 10;
  }, [taxRates, voucherDate]);

  const roundingMethod = selectedCustomer?.rounding_method ?? 0;

  function roundByMethod(v: number): number {
    if (roundingMethod === 1) return Math.floor(v);
    if (roundingMethod === 2) return Math.ceil(v);
    return Math.round(v);
  }

  const totals = useMemo(() => {
    let sales = 0;
    let cost = 0;
    let tax = 0;
    for (const l of lines) {
      if (!l.product_name.trim() || !Number(l.quantity)) continue;
      const qty = Number(l.quantity) || 0;
      const salePrice = Number(l.sale_price) || 0;
      const costPrice = Number(l.cost_price) || 0;
      const saleAmount = qty * salePrice;
      const costAmount = qty * costPrice;
      sales += saleAmount;
      cost += costAmount;
      tax += roundByMethod(saleAmount * (effectiveTaxRate / 100));
    }
    return { sales, cost, tax, grossProfit: sales - cost, grandTotal: sales + tax };
  }, [lines, effectiveTaxRate, roundingMethod]);

  function updateLine(key: string, patch: Partial<LineState>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function removeLine(key: string) {
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : prev));
  }

  function addLine() {
    setLines((prev) => [...prev, emptyLine()]);
  }

  // Enterでのカーソルの順番: 得意先 → 明細の商品コード → 商品名 → 単位 → 数量 → 仕入単価 → 売上単価 → 備考1 → 備考2 →
  // 次の明細行の商品コード（最後の行なら行を1つ足す）。伝票日付・見積書番号・担当者・規格はクリックやTabで入る
  const focusNewLine = useRef(false);
  useEffect(() => {
    if (!focusNewLine.current) return;
    focusNewLine.current = false;
    const rows = document.querySelectorAll<HTMLElement>("tr[data-line]");
    rows[rows.length - 1]?.querySelector<HTMLInputElement>(`input[aria-label="商品コード"]`)?.focus();
  }, [lines.length]);

  function handleSalesEnter(e: React.KeyboardEvent<HTMLFormElement>) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    const t = e.target as HTMLElement;
    const focusIn = (row: Element | undefined, label: string) =>
      row?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.focus();
    const rows = Array.from(e.currentTarget.querySelectorAll("tr[data-line]"));
    if (t.dataset.nav === "customer") {
      e.preventDefault();
      // まだ何も入っていない明細行の商品コードへ（無ければ行を足す）
      const empty = rows.find((r, i) => !lines[i]?.product_code.trim() && !lines[i]?.product_name.trim());
      if (empty) focusIn(empty, "商品コード");
      else {
        focusNewLine.current = true;
        addLine();
      }
      return;
    }
    const row = t.closest("tr[data-line]");
    const label = t.getAttribute("aria-label") ?? "";
    const i = LINE_ENTER_ORDER.indexOf(label);
    if (row && i >= 0) {
      // 商品コードの欄は自分でEnterを使う（商品を引く）が、カーソルはここで次へ移す
      e.preventDefault();
      if (i < LINE_ENTER_ORDER.length - 1) {
        focusIn(row, LINE_ENTER_ORDER[i + 1]);
        return;
      }
      const at = rows.indexOf(row);
      if (at < rows.length - 1) focusIn(rows[at + 1], "商品コード");
      else {
        focusNewLine.current = true;
        addLine();
      }
      return;
    }
    handleVoucherEnter(e);
  }

  // 見積書から反映: 見積書の明細を、入力中の明細の後ろに足す（空の明細行は詰める）。最後に空の行を1つ足して続けて入力できるようにする
  const [quotationNo, setQuotationNo] = useState("");
  const [quotationMessage, setQuotationMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [isQuotationPending, startQuotation] = useTransition();

  function applyQuotation() {
    setQuotationMessage(null);
    startQuotation(async () => {
      const r = await getQuotationForSales(quotationNo);
      if (!r.quotation) {
        setQuotationMessage({ ok: false, text: r.error ?? "見積書を読み込めませんでした。" });
        return;
      }
      const qt = r.quotation;
      if (customerCode && customerCode !== qt.customer_code) {
        const ok = confirm(
          `見積書 ${qt.voucher_no} の得意先（${qt.customer_code} ${qt.customer_name}）は、入力中の得意先（${customerCode}）と違います。\nこのまま明細だけ反映しますか？`,
        );
        if (!ok) return;
      }
      // 見出し行（階層タイプ）と、数量の無い行（注記・空行）は、売上伝票に入れても保存されないため入れない
      const usable = qt.lines.filter((l) => l.level === 0 && l.product_name.trim() && Number(l.quantity));
      const skipped = qt.lines.filter((l) => !(l.level === 0 && l.product_name.trim() && Number(l.quantity))).filter((l) => l.product_name.trim()).length;
      let truncated = 0;
      const fit = (v: string) => {
        const t = truncateToHalfWidth(v, DELIVERY_NOTE_NAME_MAX);
        if (t !== v) truncated++;
        return t;
      };
      const newLines: LineState[] = usable.map((l) => ({
        ...emptyLine(),
        product_code: l.product_code ?? "",
        product_name: fit(l.product_name),
        spec: fit(l.spec ?? ""),
        unit: l.unit ?? "",
        quantity: l.quantity ?? "1",
        cost_price: l.cost_price ?? "",
        sale_price: l.quote_price ?? "",
      }));
      if (newLines.length === 0) {
        setQuotationMessage({ ok: false, text: `見積書 ${qt.voucher_no} に、数量のある明細がありません。` });
        return;
      }
      if (!customerCode) handleCustomerChange(qt.customer_code);
      setLines((prev) => [...prev.filter((l) => l.product_name.trim() || l.product_code.trim()), ...newLines, emptyLine()]);
      const notes = [
        skipped > 0 ? `見出し・注記など数量の無い行${skipped}行は入れていません` : "",
        truncated > 0 ? `品名・規格が納品書に印刷できる文字数を超える${truncated}か所は切り詰めました` : "",
      ].filter(Boolean);
      setQuotationMessage({
        ok: true,
        text: `見積書 ${qt.voucher_no}（${qt.customer_name}${qt.project_name ? `・${qt.project_name}` : ""}）の明細${newLines.length}行を反映しました。${notes.length ? `（${notes.join("。")}）` : ""}`,
      });
      setQuotationNo("");
    });
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const input: SalesVoucherInput = {
      customer_code: customerCode,
      voucher_date: voucherDate,
      staff_code: staffCode.trim() || null,
      is_cash_sale: isCashSale,
      remarks: remarks || null,
      lines: lines.map((l) => ({
        product_code: l.product_code || null,
        product_name: l.product_name,
        spec: l.spec || null,
        unit: l.unit || null,
        quantity: Number(l.quantity) || 0,
        cost_price: l.cost_price === "" ? null : Number(l.cost_price),
        sale_price: l.sale_price === "" ? null : Number(l.sale_price),
        note: l.note || null,
        note2: l.note2 || null,
      })),
    };

    startTransition(async () => {
      const result =
        mode === "create"
          ? await createSalesVoucher(input)
          : await updateSalesVoucher(voucherId!, input);
      if (result.error) {
        setError(result.error);
        return;
      }
      const print = printOnSave ? await printAfterSave("delivery_note", result.id!) : "";
      // 新規は保存したらすぐ次の伝票の入力画面へ（保存した伝票は画面の上のお知らせから開ける）。編集は伝票の画面へ
      router.push(
        mode === "create"
          ? `/sales-vouchers/new?saved=${result.id}&date=${voucherDate}${print ? `&${print}` : ""}`
          : `/sales-vouchers/${result.id}${print ? `?${print}` : ""}`,
      );
    });
  }

  return (
    <form onSubmit={handleSubmit} onKeyDown={handleSalesEnter} {...halfWidthFormHandlers} className="space-y-6">
      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1.6fr)_auto]">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">得意先（F8で検索）</span>
            <div className="flex gap-1">
              <input
                value={customerCode}
                onChange={(e) => handleCustomerChange(e.target.value)}
                onKeyDown={openOnF8(() => setCustomerDialogOpen(true))}
                placeholder="コード入力 or F8で検索"
                data-halfwidth
                data-nav="customer"
                autoFocus={mode === "create"}
                required
                className="input min-w-0 flex-1"
              />
              <SearchButton onClick={() => setCustomerDialogOpen(true)} />
            </div>
            <span className="mt-1 block truncate text-xs text-slate-500">
              {customerCode ? (selectedCustomer ? selectedCustomer.name1 : "該当する得意先が見つかりません") : ""}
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
          <div className="block">
            <label htmlFor="quotation-no" className="mb-1 block text-xs font-medium text-slate-600">
              見積書番号（明細に反映）
            </label>
            <div className="flex gap-1">
              <input
                id="quotation-no"
                value={quotationNo}
                onChange={(e) => setQuotationNo(e.target.value)}
                onKeyDown={(e) => {
                  // フォームの送信を防ぎ、Enterでも反映する
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (quotationNo.trim()) applyQuotation();
                  }
                }}
                placeholder="例: 000123"
                data-halfwidth
                className="input min-w-0 flex-1"
                aria-label="見積書番号"
              />
              <button
                type="button"
                onClick={applyQuotation}
                disabled={isQuotationPending || !quotationNo.trim()}
                className="shrink-0 rounded border border-blue-300 bg-blue-50 px-3 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
              >
                {isQuotationPending ? "読込中" : "反映"}
              </button>
            </div>
          </div>
          <fieldset>
            <legend className="mb-1 block text-xs font-medium text-slate-600">担当者</legend>
            {/* 担当者は数人なので、押して選ぶ切り替えにする（1人だけ選べる）。
                最初はログインしているユーザーの担当者、得意先を選ぶとその得意先の担当者に自動で切り替わる。手で変えることもできる */}
            <div className="flex flex-wrap gap-1.5">
              {[{ code: "", name: "未設定" }, ...staffOptions].map((st) => (
                <label
                  key={st.code || "none"}
                  className="cursor-pointer rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 has-[:checked]:border-blue-600 has-[:checked]:bg-blue-600 has-[:checked]:font-semibold has-[:checked]:text-white"
                  title={st.code ? `担当者コード ${st.code}` : "担当者なし"}
                >
                  <input
                    type="radio"
                    name="staff_code"
                    value={st.code}
                    checked={staffCode === st.code}
                    onChange={() => setStaffCode(st.code)}
                    className="sr-only"
                  />
                  {st.name}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="mt-6 flex items-center gap-2">
            <input
              type="checkbox"
              checked={isCashSale}
              onChange={(e) => setIsCashSale(e.target.checked)}
              className="h-4 w-4"
            />
            <span className="text-sm text-slate-700">現金売上</span>
          </label>
        </div>
        {quotationMessage && (
          <p className={`mt-3 rounded px-3 py-2 text-xs ${quotationMessage.ok ? "bg-green-50 text-green-700" : "bg-red-50 text-red-600"}`}>
            {quotationMessage.text}
          </p>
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
          <table className="w-full min-w-[960px] text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="w-32 pb-2">商品コード</th>
                <th className="pb-2">商品名（入力で候補検索）／規格</th>
                <th className="w-16 pb-2">単位</th>
                <th className="w-20 pb-2">数量</th>
                <th className="w-24 pb-2">仕入単価</th>
                <th className="w-24 pb-2">売上単価</th>
                <th className="w-28 pb-2 pr-4 text-right">売上金額</th>
                <th className="w-36 pb-2">備考1／備考2</th>
                <th className="w-8 pb-2"></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <LineRow
                  key={line.key}
                  line={line}
                  customerCode={customerCode}
                  customerName={selectedCustomer?.name1 ?? ""}
                  onChange={updateLine}
                  onRemove={removeLine}
                />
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
        <dl className="grid grid-cols-2 gap-y-2 text-sm sm:grid-cols-6">
          <dt className="text-slate-500">売上金額</dt>
          <dd className="text-slate-800">{Math.round(totals.sales).toLocaleString()}</dd>
          <dt className="text-slate-500">仕入金額</dt>
          <dd className="text-slate-800">{Math.round(totals.cost).toLocaleString()}</dd>
          <dt className="text-slate-500">粗利額</dt>
          <dd className="text-slate-800">{Math.round(totals.grossProfit).toLocaleString()}</dd>
          <dt className="text-slate-500">消費税額</dt>
          <dd className="text-slate-800">{Math.round(totals.tax).toLocaleString()}</dd>
          <dt className="font-semibold text-slate-600">合計</dt>
          <dd className="font-semibold text-slate-900">{Math.round(totals.grandTotal).toLocaleString()}</dd>
        </dl>
      </section>

      <ClosingNotice kind="customer" code={customerCode} voucherDate={voucherDate} />

      {error && <p className="rounded bg-red-50 px-4 py-3 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={isPending}
          className="rounded bg-blue-600 px-6 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {isPending ? "保存中..." : "保存"}
        </button>
        <PrintOnSaveCheckbox checked={printOnSave} onChange={setPrintOnSave} label="伝票発行（保存と同時に納品書を印刷）" />
        <a href="/sales-vouchers" className="rounded px-6 py-2 text-sm text-slate-500 hover:bg-slate-100">
          キャンセル
        </a>
      </div>

      <SearchDialog
        open={customerDialogOpen}
        title="得意先検索"
        items={customers}
        filterFn={(c, q) => {
          const qq = q.toLowerCase();
          return c.code.toLowerCase().includes(qq) || c.name1.toLowerCase().includes(qq);
        }}
        getKey={(c) => c.code}
        columns={[
          { header: "コード", render: (c) => c.code, className: "font-mono text-slate-500" },
          { header: "得意先名", render: (c) => c.name1 },
        ]}
        onSelect={(c) => {
          handleCustomerChange(c.code);
          setCustomerDialogOpen(false);
        }}
        onClose={() => setCustomerDialogOpen(false)}
        placeholder="得意先コード or 得意先名で検索"
      />
    </form>
  );
}

const LINE_ENTER_ORDER = ["商品コード", "商品名", "単位", "数量", "仕入単価", "売上単価", "備考1", "備考2"];

function LineRow({
  line,
  customerCode,
  customerName,
  onChange,
  onRemove,
}: {
  line: LineState;
  customerCode: string;
  customerName: string;
  onChange: (key: string, patch: Partial<LineState>) => void;
  onRemove: (key: string) => void;
}) {
  // 売上単価の欄でF8: この得意先にこの商品を売った履歴
  const [histOpen, setHistOpen] = useState(false);
  const [histLoading, setHistLoading] = useState(false);
  const [histRows, setHistRows] = useState<SalesPriceHistoryRow[]>([]);
  const [histMessage, setHistMessage] = useState<string | null>(null);
  const priceRef = useRef<HTMLInputElement>(null);

  async function openHistory() {
    setHistRows([]);
    setHistOpen(true);
    if (!customerCode.trim()) {
      setHistMessage("先に得意先を入力してください。");
      return;
    }
    if (!line.product_code.trim() && !line.product_name.trim()) {
      setHistMessage("先に商品を入力してください。");
      return;
    }
    setHistMessage(null);
    setHistLoading(true);
    try {
      setHistRows(await searchSalesPriceHistory(customerCode, line.product_code, line.product_name));
    } finally {
      setHistLoading(false);
    }
  }

  function closeHistory() {
    setHistOpen(false);
    setTimeout(() => priceRef.current?.focus(), 0);
  }

  const [query, setQuery] = useState(line.product_name);
  const [results, setResults] = useState<ProductSearchResult[]>([]);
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
      const r = await searchProducts(v);
      setResults(r);
      setOpen(r.length > 0);
    }, 300);
  }

  function selectProduct(p: ProductSearchResult) {
    if (p.code === HANDWRITE_PRODUCT_CODE) {
      // 手打ち用コードはマスタの仮の名前（手打ち商品）を使わず、品名は利用者が入力する
      onChange(line.key, { product_code: p.code });
      setOpen(false);
      return;
    }
    // 商品マスタの名前・規格が納品書に印刷できる文字数より長い場合は、印刷できる分までにする
    const name = truncateToHalfWidth(p.name, DELIVERY_NOTE_NAME_MAX);
    onChange(line.key, {
      product_code: p.code,
      product_name: name,
      spec: truncateToHalfWidth(p.spec ?? "", DELIVERY_NOTE_NAME_MAX),
      unit: p.unit_code ?? "",
      cost_price: p.standard_cost ?? "",
      sale_price: p.sale_price_1 ?? "",
    });
    setQuery(name);
    setOpen(false);
  }

  const qty = Number(line.quantity) || 0;
  const salePrice = Number(line.sale_price) || 0;
  const saleAmount = qty * salePrice;

  return (
    <tr className="border-t border-slate-100 align-top" data-line={line.key}>
      <td className="py-1 pr-2">
        <ProductCodeInput
          code={line.product_code}
          onCodeChange={(c) => onChange(line.key, { product_code: c })}
          onResolved={selectProduct}
          priceColumn="sale"
        />
      </td>
      <td className="relative py-1 pr-2">
        <div className="flex gap-1">
          <PrintWidthInput
            value={query}
            onValueChange={handleQueryChange}
            maxHalfWidth={DELIVERY_NOTE_NAME_MAX}
            aria-label="商品名"
            onFocus={() => results.length > 0 && setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={openOnF8(() => setDialogOpen(true))}
            placeholder={
              line.product_code === HANDWRITE_PRODUCT_CODE ? "品名を入力" : "商品名 or コードで検索（F8で検索ダイアログ）"
            }
            className="input shrink-0"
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
        {/* 候補の一覧は商品名の欄のすぐ下に重ねて出す。規格は、実際の伝票と同じく商品名の下の段に入力する */}
        <PrintWidthInput
          value={line.spec}
          onValueChange={(v) => onChange(line.key, { spec: v })}
          maxHalfWidth={DELIVERY_NOTE_NAME_MAX}
          placeholder="規格"
          aria-label="規格"
          className="input mt-1"
        />
        <SearchDialog
          open={dialogOpen}
          title="商品検索"
          fetchResults={searchProducts}
          getKey={(p) => p.code}
          columns={[
            { header: "コード", render: (p) => p.code, className: "font-mono text-slate-500" },
            { header: "商品名", render: (p) => p.name },
            { header: "規格", render: (p) => p.spec ?? "" },
            { header: "売上単価1", render: (p) => p.sale_price_1 ?? "", className: "text-right" },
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
        <input
          type="number"
          step="0.01"
          value={line.cost_price}
          onChange={(e) => onChange(line.key, { cost_price: e.target.value })}
          aria-label="仕入単価"
          className="input"
        />
      </td>
      <td className="py-1 pr-2">
        <input
          ref={priceRef}
          type="number"
          step="0.01"
          value={line.sale_price}
          onChange={(e) => onChange(line.key, { sale_price: e.target.value })}
          onKeyDown={openOnF8(openHistory)}
          title="F8でこの得意先への売上履歴"
          aria-label="売上単価"
          className="input"
        />
        {/* スマホ・タブレットにはF8キーが無いため、押して開くこともできる */}
        <button type="button" onClick={openHistory} className="mt-0.5 text-xs text-blue-600 hover:underline" title="この得意先への売上履歴（F8）">
          履歴
        </button>
        <PriceHistoryDialog
          open={histOpen}
          title={`売上履歴: ${customerName || customerCode} ／ ${line.product_name || line.product_code}`}
          loading={histLoading}
          rows={histRows}
          message={histMessage}
          onSelect={(r) => {
            onChange(line.key, { sale_price: r.sale_price ?? "" });
            closeHistory();
          }}
          onClose={closeHistory}
        />
      </td>
      <td className="py-2 pr-4 text-right text-slate-700">{Math.round(saleAmount).toLocaleString()}</td>
      <td className="py-1 pr-2">
        {/* 備考は旧システムと同じく2行（備考1・備考2）。納品書にも上下2段で印刷する */}
        <input
          value={line.note}
          onChange={(e) => onChange(line.key, { note: e.target.value })}
          placeholder="備考1"
          aria-label="備考1"
          maxLength={100}
          className="input"
        />
        <input
          value={line.note2}
          onChange={(e) => onChange(line.key, { note2: e.target.value })}
          placeholder="備考2"
          aria-label="備考2"
          maxLength={100}
          className="input mt-1"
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
