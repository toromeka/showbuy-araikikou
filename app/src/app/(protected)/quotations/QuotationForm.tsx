"use client";

import { DraftBanner, useFormDraft } from "@/components/FormDraft";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createQuotation,
  lastQuotationConditions,
  updateQuotation,
  type QuotationInput,
} from "@/lib/actions/quotations";
import { searchProducts, type ProductSearchResult } from "@/lib/actions/sales-vouchers";
import { SearchButton, SearchDialog, openOnF8 } from "@/components/SearchDialog";
import { halfWidthFormHandlers } from "@/lib/halfwidth";
import { PrintOnSaveCheckbox, printAfterSave, usePrintOnSave } from "@/components/PrintOnSave";
import { UnitInput } from "@/components/UnitInput";
import { ProductCodeInput } from "@/components/ProductCodeInput";
import { PrintWidthInput } from "@/components/PrintWidthInput";
import { HANDWRITE_PRODUCT_CODE } from "@/lib/product-codes";
import {
  QUOTATION_NAME_MAX,
  QUOTATION_ROWS_PER_PAGE,
  quotationLineKind,
  type QuotationLineKind,
} from "@/lib/quotation-rules";
import type { QuotationConditionOptions } from "@/lib/quotation-form-data";

// 見積の入力画面。
// 上の部分は印刷される御見積書と同じ並び（宛先・御見積金額・案件名・条件）にしている。
// 明細は印刷と同じ行番号で並べ、数量も単価も無い行は「注記」、何も無い行は「空行」として、そのまま印刷される。
// 最後の明細の次の行に「※ 合計 ※」が自動で入る（画面でも同じ位置に表示する）。
// Enterキーで次の入力欄に移る（最後の行の最後の欄では行を1つ足す）。保存は「保存」ボタンだけで行う。

type CustomerOption = { code: string; name1: string; staff_code: string | null; honorific: string | null };
type StaffOption = { code: string; name: string };

type LineState = {
  key: string;
  level: number; // 0=明細行, 1〜3=見出し行
  product_code: string;
  product_name: string;
  spec: string;
  unit: string;
  quantity: string;
  cost_price: string;
  quote_price: string;
};

function emptyLine(): LineState {
  return {
    key: Math.random().toString(36).slice(2),
    level: 0,
    product_code: "",
    product_name: "",
    spec: "",
    unit: "",
    quantity: "",
    cost_price: "",
    quote_price: "",
  };
}

const toNum = (v: string): number | null => (v.trim() === "" || Number.isNaN(Number(v)) ? null : Number(v));

function lineKind(l: LineState, isHierarchical: boolean): QuotationLineKind {
  return quotationLineKind({
    level: isHierarchical ? l.level : 0,
    name: l.product_name,
    spec: l.spec,
    quantity: toNum(l.quantity),
    hasPrice: toNum(l.quote_price) != null,
  });
}

function lineAmount(l: LineState, price: string): number | null {
  const q = toNum(l.quantity);
  const p = toNum(price);
  if (q == null || p == null) return null;
  return Math.round(q * p * 100) / 100;
}

const yenStr = (n: number) => Math.round(n).toLocaleString("ja-JP");

type ConditionKey = keyof QuotationConditionOptions;

export function QuotationForm({
  mode,
  quotationId,
  customers,
  staffOptions,
  conditionOptions,
  today,
  defaults,
}: {
  mode: "create" | "edit";
  quotationId?: string;
  customers: CustomerOption[];
  staffOptions: StaffOption[];
  conditionOptions: QuotationConditionOptions;
  today?: string; // 新規登録の見積日の初期値（日本時間の今日）
  defaults?: {
    customer_code: string;
    staff_code: string | null;
    quotation_date: string;
    reference_no: string | null;
    sub_no: string | null;
    counterpart_staff: string | null;
    project_name1: string | null;
    project_name2: string | null;
    delivery_terms: string | null;
    delivery_place: string | null;
    freight_terms: string | null;
    payment_terms: string | null;
    valid_until_text: string | null;
    remarks: string | null;
    is_hierarchical: boolean;
    tax_calculated: boolean;
    lines: LineState[];
  };
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [customerCode, setCustomerCode] = useState(defaults?.customer_code ?? "");
  const [staffCode, setStaffCode] = useState(defaults?.staff_code ?? "");
  const [quotationDate, setQuotationDate] = useState(
    defaults?.quotation_date ?? today ?? "",
  );
  const [referenceNo, setReferenceNo] = useState(defaults?.reference_no ?? "");
  const [subNo, setSubNo] = useState(defaults?.sub_no ?? "");
  const [counterpartStaff, setCounterpartStaff] = useState(defaults?.counterpart_staff ?? "");
  const [projectName1, setProjectName1] = useState(defaults?.project_name1 ?? "");
  const [projectName2, setProjectName2] = useState(defaults?.project_name2 ?? "");
  const [showProject2, setShowProject2] = useState(!!defaults?.project_name2);
  const [conditions, setConditions] = useState<Record<ConditionKey, string>>({
    delivery_place: defaults?.delivery_place ?? "",
    payment_terms: defaults?.payment_terms ?? "",
    delivery_terms: defaults?.delivery_terms ?? "",
    freight_terms: defaults?.freight_terms ?? "",
    valid_until_text: defaults?.valid_until_text ?? "",
  });
  const [remarks, setRemarks] = useState(defaults?.remarks ?? "");
  const [isHierarchical, setIsHierarchical] = useState(defaults?.is_hierarchical ?? false);
  // 見積書はふだん税抜価格で出す（印刷の注記「上記価格には消費税は含まれておりません」）ため、新規作成時はチェックなしで始める
  const [taxCalculated, setTaxCalculated] = useState(defaults?.tax_calculated ?? false);
  const [lines, setLines] = useState<LineState[]>(
    defaults?.lines?.length ? defaults.lines : [emptyLine(), emptyLine(), emptyLine()],
  );
  const [customerDialogOpen, setCustomerDialogOpen] = useState(false);
  const [showOther, setShowOther] = useState(!!(defaults?.reference_no || defaults?.sub_no || defaults?.remarks));

  const tableRef = useRef<HTMLTableSectionElement>(null);
  // 行を足したあとに、その行の最初の入力欄へ移るための目印
  const focusLineKey = useRef<string | null>(null);

  const selectedCustomer = customers.find((c) => c.code === customerCode);

  function handleCustomerChange(code: string) {
    setCustomerCode(code);
    const c = customers.find((x) => x.code === code);
    if (c?.staff_code && !staffCode) setStaffCode(c.staff_code);
  }

  async function fillLastConditions() {
    setNotice(null);
    const last = await lastQuotationConditions(customerCode);
    if (!last) {
      setNotice("この得意先の見積書はまだありません。");
      return;
    }
    setConditions({
      delivery_place: last.delivery_place ?? "",
      payment_terms: last.payment_terms ?? "",
      delivery_terms: last.delivery_terms ?? "",
      freight_terms: last.freight_terms ?? "",
      valid_until_text: last.valid_until_text ?? "",
    });
    setNotice(`見積書 ${last.voucher_no} の条件を入れました。`);
  }

  // 印刷される明細の行数（最後の入力行まで。後ろの空行は印刷されない）
  const usedCount = useMemo(() => {
    let last = lines.length - 1;
    while (last >= 0 && lineKind(lines[last], isHierarchical) === "blank" && !lines[last].product_code) last--;
    return last + 1;
  }, [lines, isHierarchical]);

  const totals = useMemo(() => {
    let quote = 0;
    let cost = 0;
    for (const l of lines) {
      if (lineKind(l, isHierarchical) !== "item") continue;
      quote += lineAmount(l, l.quote_price) ?? 0;
      cost += lineAmount(l, l.cost_price) ?? 0;
    }
    return { quote, cost, grossProfit: quote - cost };
  }, [lines, isHierarchical]);

  const printedRows = usedCount + 1; // 合計の行を含む
  const pages = Math.max(1, Math.ceil(printedRows / QUOTATION_ROWS_PER_PAGE));
  const roomLeft = pages * QUOTATION_ROWS_PER_PAGE - printedRows;

  useEffect(() => {
    const key = focusLineKey.current;
    if (!key || !tableRef.current) return;
    focusLineKey.current = null;
    tableRef.current.querySelector<HTMLElement>(`tr[data-line="${key}"] [data-nav]`)?.focus();
  }, [lines]);

  function updateLine(key: string, patch: Partial<LineState>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function removeLine(key: string) {
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : [emptyLine()]));
  }

  function insertLine(index: number) {
    const line = emptyLine();
    focusLineKey.current = line.key;
    setLines((prev) => [...prev.slice(0, index), line, ...prev.slice(index)]);
  }

  function moveLine(index: number, dir: -1 | 1) {
    setLines((prev) => {
      const to = index + dir;
      if (to < 0 || to >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });
  }

  function addLines(n: number) {
    const added = Array.from({ length: n }, emptyLine);
    focusLineKey.current = added[0].key;
    setLines((prev) => [...prev, ...added]);
  }

  // Enterキーで次の入力欄へ移る（日本語の変換を確定するEnterや、各欄が自分で使うEnterは除く）
  const [printOnSave, setPrintOnSave] = usePrintOnSave("quotation");

  function handleKeyDown(e: React.KeyboardEvent<HTMLFormElement>) {
    if (e.key !== "Enter" || e.defaultPrevented || e.nativeEvent.isComposing) return;
    const target = e.target as HTMLElement;
    if (target.tagName !== "INPUT" && target.tagName !== "SELECT") return;
    const type = (target as HTMLInputElement).type;
    if (type === "submit" || type === "button" || type === "checkbox") return;
    e.preventDefault();
    const fields = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-nav]"));
    const i = fields.indexOf(target);
    if (i < 0) return;
    const next = fields[i + 1];
    const row = target.closest("tr[data-line]");
    // 最後の行の最後の欄なら、行を1つ足してそこへ移る
    if (row && row.getAttribute("data-line") === lines[lines.length - 1]?.key && (!next || !row.contains(next))) {
      addLines(1);
      return;
    }
    next?.focus();
  }

  // 入力途中の内容をこのブラウザに自動保存し、エラーで読み込み直したときなどに「戻す」で戻せるようにする
  const draft = useFormDraft(
    mode === "create" ? "draft:quotation:new" : `draft:quotation:edit:${quotationId}`,
    { customerCode, staffCode, quotationDate, referenceNo, subNo, counterpartStaff, projectName1, projectName2, conditions, remarks, isHierarchical, taxCalculated, lines },
    (d) => {
      setCustomerCode(d.customerCode);
      setStaffCode(d.staffCode);
      setQuotationDate(d.quotationDate);
      setReferenceNo(d.referenceNo);
      setSubNo(d.subNo);
      setCounterpartStaff(d.counterpartStaff);
      setProjectName1(d.projectName1);
      setProjectName2(d.projectName2);
      setConditions(d.conditions);
      setRemarks(d.remarks);
      setIsHierarchical(d.isHierarchical);
      setTaxCalculated(d.taxCalculated);
      setShowProject2(!!d.projectName2);
      setShowOther(!!(d.referenceNo || d.subNo || d.remarks));
      // 明細の行の部品を作り直すため、行の目印は新しくする
      setLines(d.lines.map((l) => ({ ...l, key: emptyLine().key })));
    },
  );

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const input: QuotationInput = {
      customer_code: customerCode,
      staff_code: staffCode || null,
      quotation_date: quotationDate,
      reference_no: referenceNo || null,
      sub_no: subNo || null,
      counterpart_staff: counterpartStaff.trim() || null,
      project_name1: projectName1.trim() || null,
      project_name2: projectName2.trim() || null,
      delivery_terms: conditions.delivery_terms.trim() || null,
      delivery_place: conditions.delivery_place.trim() || null,
      freight_terms: conditions.freight_terms.trim() || null,
      payment_terms: conditions.payment_terms.trim() || null,
      valid_until_text: conditions.valid_until_text.trim() || null,
      remarks: remarks.trim() || null,
      is_hierarchical: isHierarchical,
      tax_calculated: taxCalculated,
      lines: lines.map((l) => ({
        level: isHierarchical ? l.level : 0,
        product_code: l.product_code || null,
        product_name: l.product_name,
        spec: l.spec || null,
        unit: l.unit || null,
        quantity: toNum(l.quantity),
        cost_price: toNum(l.cost_price),
        quote_price: toNum(l.quote_price),
      })),
    };

    startTransition(async () => {
      const result =
        mode === "create" ? await createQuotation(input) : await updateQuotation(quotationId!, input);
      if (result.error) {
        setError(result.error);
        return;
      }
      draft.clear();
      const query = printOnSave ? `?${await printAfterSave("quotation", result.id!)}` : "";
      router.push(`/quotations/${result.id}${query}`);
    });
  }

  const conditionInput = (key: ConditionKey, label: string) => (
    <label className="flex items-center gap-2 border-b border-slate-300 pb-1">
      <span className="w-20 shrink-0 text-sm text-slate-600">{label}：</span>
      <PrintWidthInput
        value={conditions[key]}
        onValueChange={(v) => setConditions((prev) => ({ ...prev, [key]: v }))}
        maxHalfWidth={36}
        list={`q-cond-${key}`}
        data-nav
        className="input min-w-0 flex-1"
        style={{ width: "100%" }}
      />
      <datalist id={`q-cond-${key}`}>
        {conditionOptions[key].map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
    </label>
  );

  return (
    <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} {...halfWidthFormHandlers} className="space-y-6">
      {draft.pending && <DraftBanner at={draft.pending.at} onRestore={draft.restore} onDiscard={draft.discard} />}
      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="grid gap-x-8 gap-y-4 lg:grid-cols-2">
          {/* 左側: 宛先・御見積金額（印刷の左上と同じ並び） */}
          <div className="space-y-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">得意先（F8で検索）</span>
              <div className="flex items-center gap-1">
                <input
                  value={customerCode}
                  onChange={(e) => handleCustomerChange(e.target.value)}
                  onKeyDown={openOnF8(() => setCustomerDialogOpen(true))}
                  placeholder="コード"
                  data-halfwidth
                  required
                  data-nav
                  className="input w-28 font-mono"
                />
                <SearchButton onClick={() => setCustomerDialogOpen(true)} />
                <span className="ml-2 min-w-0 flex-1 truncate border-b border-slate-300 pb-1 text-base text-slate-800">
                  {customerCode &&
                    (selectedCustomer ? (
                      <>
                        {selectedCustomer.name1}
                        <span className="ml-3 text-slate-500">{!selectedCustomer.honorific?.trim() || /^[0-9０-９]+$/.test(selectedCustomer.honorific.trim()) ? "御中" : selectedCustomer.honorific.trim()}</span>
                      </>
                    ) : (
                      <span className="text-sm text-red-600">該当する得意先が見つかりません</span>
                    ))}
                </span>
              </div>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">相手先担当（「様」は自動で付きます）</span>
              <div className="flex items-center gap-2">
                <input
                  value={counterpartStaff}
                  onChange={(e) => setCounterpartStaff(e.target.value)}
                  placeholder="例: 社長、営業部 山田"
                  maxLength={60}
                  data-nav
                  className="input flex-1"
                />
                <span className="text-sm text-slate-600">様</span>
              </div>
            </label>
            <div className="flex items-baseline justify-between border-b border-slate-300 pb-1">
              <span className="text-sm font-bold text-slate-700">御見積金額</span>
              <span className="text-lg font-bold text-slate-900">¥{yenStr(totals.quote)}-</span>
            </div>
          </div>

          {/* 右側: 見積日・担当者 */}
          <div className="grid grid-cols-2 content-start gap-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">見積日</span>
              <input
                type="date"
                value={quotationDate}
                onChange={(e) => setQuotationDate(e.target.value)}
                required
                data-nav
                className="input"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">担当者（自社）</span>
              <select value={staffCode} onChange={(e) => setStaffCode(e.target.value)} data-nav className="input">
                <option value="">（未設定）</option>
                {staffOptions.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} - {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {/* 案件名と条件（印刷と同じ並び: 左に受渡場所・支払条件、右に納期・荷造運賃・有効期限） */}
        <div className="mt-6 space-y-3">
          <div>
            <span className="mb-1 block text-xs font-medium text-slate-600">案件名</span>
            <PrintWidthInput
              value={projectName1}
              onValueChange={setProjectName1}
              maxHalfWidth={60}
              placeholder="例: 北川用特殊生爪"
              aria-label="案件名"
              data-nav
              className="input"
              style={{ width: "100%" }}
            />
            {showProject2 ? (
              <PrintWidthInput
                value={projectName2}
                onValueChange={setProjectName2}
                maxHalfWidth={60}
                placeholder="案件名 2行目（任意）"
                aria-label="案件名 2行目"
                data-nav
                className="input mt-2"
                style={{ width: "100%" }}
              />
            ) : (
              <button
                type="button"
                onClick={() => setShowProject2(true)}
                className="mt-1 text-xs text-blue-600 hover:underline"
              >
                + 案件名の2行目を使う
              </button>
            )}
          </div>
          <div className="grid gap-x-8 gap-y-3 lg:grid-cols-2">
            <div className="space-y-3">
              {conditionInput("delivery_place", "受渡場所")}
              {conditionInput("payment_terms", "支払条件")}
            </div>
            <div className="space-y-3">
              {conditionInput("delivery_terms", "納　　期")}
              {conditionInput("freight_terms", "荷造運賃")}
              {conditionInput("valid_until_text", "有効期限")}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <button
              type="button"
              onClick={fillLastConditions}
              disabled={!selectedCustomer}
              className="rounded border border-slate-300 px-3 py-1.5 font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              この得意先の前回の条件を入れる
            </button>
            <span className="text-slate-400">条件の欄は、これまでに使った文言から選ぶこともできます。</span>
            {notice && <span className="text-emerald-700">{notice}</span>}
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-6">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={isHierarchical}
              onChange={(e) => setIsHierarchical(e.target.checked)}
              className="h-4 w-4"
            />
            <span className="text-sm text-slate-700">階層タイプ（見出し行を使用する）</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={taxCalculated}
              onChange={(e) => setTaxCalculated(e.target.checked)}
              className="h-4 w-4"
            />
            <span className="text-sm text-slate-700">単価に消費税を含めている（印刷の注記が「含まれております」になります）</span>
          </label>
          <button type="button" onClick={() => setShowOther((v) => !v)} className="text-xs text-blue-600 hover:underline">
            {showOther ? "参照番号・補助番号・備考を閉じる" : "参照番号・補助番号・備考を入力する"}
          </button>
        </div>
        {showOther && (
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">参照番号</span>
              <input value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} maxLength={15} className="input" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">補助番号</span>
              <input value={subNo} onChange={(e) => setSubNo(e.target.value)} maxLength={15} className="input" />
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs font-medium text-slate-600">備考（表の下の右側に印刷されます）</span>
              <input value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={88} className="input" />
            </label>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-600">明細</h2>
          <p className="text-xs text-slate-500">
            数量も単価も入れない行は<span className="font-semibold">注記</span>（在庫・納期などの文字だけの行）、
            何も入れない行は<span className="font-semibold">空行</span>として、そのまま印刷されます。Enterキーで次の欄に移ります。
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1160px] text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="w-10 pb-2 text-center">No</th>
                {isHierarchical && <th className="w-28 pb-2">行種別</th>}
                <th className="w-36 pb-2">商品コード</th>
                <th className="pb-2">品名（入力で候補検索）</th>
                <th className="pb-2">規格</th>
                <th className="w-20 pb-2">数量</th>
                <th className="w-16 pb-2">単位</th>
                <th className="w-28 pb-2">単価</th>
                <th className="w-28 pb-2 text-right">金額</th>
                <th className="w-24 pb-2 text-slate-400">原価単価</th>
                <th className="w-24 pb-2"></th>
              </tr>
            </thead>
            <tbody ref={tableRef}>
              {lines.map((line, index) => (
                <LineRow
                  key={line.key}
                  no={index + 1}
                  line={line}
                  kind={lineKind(line, isHierarchical)}
                  isHierarchical={isHierarchical}
                  isFirst={index === 0}
                  isLast={index === lines.length - 1}
                  onChange={updateLine}
                  onRemove={removeLine}
                  onInsertAbove={() => insertLine(index)}
                  onMove={(dir) => moveLine(index, dir)}
                />
              ))}
              <tr className="border-t border-slate-200 bg-slate-50">
                <td className="py-2 text-center text-xs text-slate-400">{usedCount + 1}</td>
                <td colSpan={isHierarchical ? 7 : 6} className="py-2 pl-8 text-slate-600">
                  ※　合　計　※
                  <span className="ml-2 text-xs text-slate-400">（印刷では最後の明細の次の行に入ります）</span>
                </td>
                <td className="py-2 pr-2 text-right font-semibold text-slate-900">{yenStr(totals.quote)}</td>
                <td colSpan={2}></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => addLines(1)}
            className="rounded border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            + 行を追加
          </button>
          <button
            type="button"
            onClick={() => addLines(5)}
            className="rounded border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            + 5行追加
          </button>
          <span className={`ml-2 text-xs ${pages > 1 ? "text-amber-700" : "text-slate-500"}`}>
            印刷すると {pages} 枚（1枚 {QUOTATION_ROWS_PER_PAGE} 行、合計の行を含む）。
            {pages === 1 ? `あと ${roomLeft} 行まで1枚に収まります。` : `合計は${pages}枚目に入ります。`}
          </span>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <dl className="grid grid-cols-2 gap-y-2 text-sm sm:grid-cols-4">
          <dt className="text-slate-500">見積金額</dt>
          <dd className="text-slate-800">{yenStr(totals.quote)}</dd>
          <dt className="text-slate-500">原価金額</dt>
          <dd className="text-slate-800">{yenStr(totals.cost)}</dd>
          <dt className="font-semibold text-slate-600">粗利額</dt>
          <dd className="font-semibold text-slate-900">{yenStr(totals.grossProfit)}</dd>
        </dl>
        <p className="mt-2 text-xs text-slate-400">
          原価・粗利は見積書には印刷されません。
          {isHierarchical && " 見出し行は金額の集計に含まれません。"}
        </p>
      </section>

      {error && <p className="rounded bg-red-50 px-4 py-3 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={isPending}
          className="rounded bg-blue-600 px-6 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {isPending ? "保存中..." : "保存"}
        </button>
        <PrintOnSaveCheckbox checked={printOnSave} onChange={setPrintOnSave} label="保存と同時に見積書を印刷" />
        <Link href="/quotations" className="rounded px-6 py-2 text-sm text-slate-500 hover:bg-slate-100">
          キャンセル
        </Link>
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

const LEVEL_OPTIONS = [
  { value: 0, label: "明細行" },
  { value: 1, label: "見出し（大）" },
  { value: 2, label: "見出し（中）" },
  { value: 3, label: "見出し（小）" },
];

const KIND_LABEL: Record<QuotationLineKind, string> = { item: "", note: "注記", blank: "空行", heading: "見出し" };

function LineRow({
  no,
  line,
  kind,
  isHierarchical,
  isFirst,
  isLast,
  onChange,
  onRemove,
  onInsertAbove,
  onMove,
}: {
  no: number;
  line: LineState;
  kind: QuotationLineKind;
  isHierarchical: boolean;
  isFirst: boolean;
  isLast: boolean;
  onChange: (key: string, patch: Partial<LineState>) => void;
  onRemove: (key: string) => void;
  onInsertAbove: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  const isHeading = isHierarchical && line.level > 0;

  const [results, setResults] = useState<ProductSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function handleNameChange(v: string) {
    // 商品コードが入っている行（手打ち用コード「1」を含む）は品名を書き換えるだけで、候補検索はしない
    onChange(line.key, { product_name: v });
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (isHeading || line.product_code || v.trim().length === 0) {
      setResults([]);
      setOpen(false);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      const r = await searchProducts(v);
      setResults(r);
      setHighlight(0);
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
    onChange(line.key, {
      product_code: p.code,
      product_name: p.name,
      spec: p.spec ?? "",
      unit: p.unit_code ?? "",
      cost_price: p.standard_cost ?? "",
      quote_price: p.sale_price_1 ?? "",
      // 商品を選んだら数量は1から始める（注記の行は数量を空のままにする）
      quantity: line.quantity === "" ? "1" : line.quantity,
    });
    setOpen(false);
  }

  function handleNameKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (open && results.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlight((h) => Math.min(results.length - 1, h + 1));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlight((h) => Math.max(0, h - 1));
        return;
      }
      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
        // 候補が出ているときのEnterは、選んでいる候補で確定する（次の欄へは移らない）
        e.preventDefault();
        selectProduct(results[highlight]);
        return;
      }
      if (e.key === "Escape") {
        setOpen(false);
        return;
      }
    }
    openOnF8(() => setDialogOpen(true))(e);
  }

  const amount = kind === "item" ? lineAmount(line, line.quote_price) : null;
  const indent = isHierarchical ? Math.max(0, line.level) * 16 : 0;

  return (
    <tr data-line={line.key} className={`border-t border-slate-100 align-top ${kind === "blank" ? "bg-slate-50/60" : ""}`}>
      <td className="py-2 text-center text-xs text-slate-500">
        {no}
        {KIND_LABEL[kind] && <span className="mt-0.5 block text-[10px] text-slate-400">{KIND_LABEL[kind]}</span>}
      </td>
      {isHierarchical && (
        <td className="py-1 pr-2">
          <select
            value={line.level}
            onChange={(e) => onChange(line.key, { level: Number(e.target.value) })}
            className="input"
          >
            {LEVEL_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </td>
      )}
      <td className="py-1 pr-2">
        {!isHeading && (
          <ProductCodeInput
            code={line.product_code}
            onCodeChange={(c) => onChange(line.key, { product_code: c })}
            onResolved={selectProduct}
            priceColumn="sale"
          />
        )}
      </td>
      <td className="relative py-1 pr-2" style={{ paddingLeft: indent }}>
        {isHeading ? (
          <PrintWidthInput
            value={line.product_name}
            onValueChange={(v) => onChange(line.key, { product_name: v })}
            maxHalfWidth={QUOTATION_NAME_MAX}
            placeholder="見出しテキスト"
            data-nav
            className="input font-semibold"
            style={{ width: "100%" }}
          />
        ) : (
          <>
            <div className="flex gap-1">
              <PrintWidthInput
                value={line.product_name}
                onValueChange={handleNameChange}
                maxHalfWidth={QUOTATION_NAME_MAX}
                onFocus={() => results.length > 0 && setOpen(true)}
                onBlur={() => setTimeout(() => setOpen(false), 150)}
                onKeyDown={handleNameKeyDown}
                placeholder={
                  line.product_code === HANDWRITE_PRODUCT_CODE ? "品名を入力" : "品名・注記（F8で商品検索）"
                }
                data-nav
                className="input min-w-0 flex-1"
                style={{ width: "100%" }}
              />
              <SearchButton onClick={() => setDialogOpen(true)} />
            </div>
            {open && (
              <ul className="absolute z-10 mt-1 max-h-56 w-96 overflow-y-auto rounded border border-slate-200 bg-white shadow-lg">
                {results.map((p, i) => (
                  <li key={p.code}>
                    <button
                      type="button"
                      onMouseDown={() => selectProduct(p)}
                      className={`block w-full px-3 py-2 text-left text-xs hover:bg-blue-50 ${i === highlight ? "bg-blue-50" : ""}`}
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
          </>
        )}
      </td>
      {isHeading ? (
        <td className="py-2 pr-2 text-slate-300" colSpan={6}>
          （見出し行は数量・金額を持ちません）
        </td>
      ) : (
        <>
          <td className="py-1 pr-2">
            <PrintWidthInput
              value={line.spec}
              onValueChange={(v) => onChange(line.key, { spec: v })}
              maxHalfWidth={QUOTATION_NAME_MAX}
              placeholder={kind === "note" ? "2段目（任意）" : ""}
              data-nav
              className="input"
              style={{ width: "100%" }}
            />
          </td>
          <td className="py-1 pr-2">
            <input
              type="number"
              step="0.001"
              value={line.quantity}
              onChange={(e) => onChange(line.key, { quantity: e.target.value })}
              aria-label="数量"
              data-nav
              className="input text-right"
            />
          </td>
          <td className="py-1 pr-2">
            <UnitInput
              value={line.unit}
              onChange={(v) => onChange(line.key, { unit: v })}
              productCode={line.product_code}
              productName={line.product_name}
              spec={line.spec}
              inputProps={{ "data-nav": true } as React.InputHTMLAttributes<HTMLInputElement>}
            />
          </td>
          <td className="py-1 pr-2">
            <input
              type="number"
              step="0.01"
              value={line.quote_price}
              onChange={(e) => onChange(line.key, { quote_price: e.target.value })}
              aria-label="単価"
              data-nav
              className="input text-right"
            />
          </td>
          <td className="py-2 pr-2 text-right text-slate-700">
            {amount != null ? yenStr(amount) : <span className="text-xs text-slate-300">{KIND_LABEL[kind]}</span>}
          </td>
          <td className="py-1 pr-2">
            <input
              type="number"
              step="0.01"
              value={line.cost_price}
              onChange={(e) => onChange(line.key, { cost_price: e.target.value })}
              title="原価単価（見積書には印刷されません）"
              aria-label="原価単価"
              className="input text-right text-slate-500"
            />
          </td>
        </>
      )}
      <td className="whitespace-nowrap py-1 text-center">
        <button type="button" onClick={() => onMove(-1)} disabled={isFirst} className="px-1 text-slate-400 hover:text-slate-700 disabled:opacity-30" title="上へ">
          ↑
        </button>
        <button type="button" onClick={() => onMove(1)} disabled={isLast} className="px-1 text-slate-400 hover:text-slate-700 disabled:opacity-30" title="下へ">
          ↓
        </button>
        <button type="button" onClick={onInsertAbove} className="px-1 text-slate-400 hover:text-blue-600" title="この上に1行入れる">
          ＋
        </button>
        <button type="button" onClick={() => onRemove(line.key)} className="px-1 text-slate-400 hover:text-red-600" title="この行を削除">
          ×
        </button>
      </td>
    </tr>
  );
}
