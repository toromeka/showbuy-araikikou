import { escapeHtml, fitText, pdfPage, qtyStr, slashDate, slipCompanyHtml, SLIP_BASE_STYLE, unitPriceStr, yen } from "@/lib/pdf";

// 請求書の用紙のレイアウト（DBに触れない部分）。src/lib/print/invoice.ts から使う。
// 2026-12 に、今お使いの請求書（旧システムで印刷したものをスキャンしたPDF）を実測して作り直した。
// 納品書と同じく、色付きの用紙に罫線・見出し・網掛けも含めてすべてこちらで印刷する前提で、
// 各部の位置はA4用紙の左上からのmmで固定している（余白0で出力）。
// 明細は1ページ21行。行が多いときは複数ページに分け、上の部分（宛先・自社・請求金額の表）は各ページに印刷する。

// 1ページの明細の行数（見本の請求書は21行で1ページ）
export const INVOICE_LINES_PER_PAGE = 21;

// 本文の文字の大きさと、小さめの文字（登録番号・挨拶文など）。
// 2026-12: 印刷してみて「全体的に少し大きい」とのことで、約1割小さくした（15.5px → 14px）
const FONT_PX = 14;
const SMALL_PX = 12.5;
// 見出し（請求金額の表・明細の表）と、請求金額の数字
const HEAD_PX = 14.5;

// 請求書の文字はIPAゴシック（MSゴシックと同じ形・同じ文字幅の等幅フォント）。
// 納品書のBIZ UDゴシックは線が太く、請求書では「もっさりしている」とのことで変えた。
// どちらも全角=1文字・半角=0.5文字の等幅なので、文字数から幅を見積もる fitText はそのまま使える
const INVOICE_FONT = `"IPAGothic", "IPAゴシック", "BIZ UDGothic", monospace`;

// 白黒で印刷する前提で、網掛けは灰色だけにする
const SHADE_HEAD = "#d6d6d6";
const SHADE_ROW = "#ededed";

// 明細の列の幅（mm）。左から 日付・伝票No・商品名／規格・数量／単位・単価・金額・備考（合計191.5mm）
const COLS = { date: 13.6, no: 15.2, name: 61, qty: 22, price: 28.8, amount: 28.9, note: 22 };
// 各欄の中で文字を置ける幅（左右の余白1.2mmずつを引いたもの）
const inner = (mm: number) => mm - 2.4;
const TABLE_LEFT_MM = 10.3;
const TABLE_WIDTH_MM = 191.5;

type Amount = { toString(): string } | number;

// 明細の1行。売上伝票の明細行と、入金伝票の明細行（振込・手数料など）の両方をこの形にする。
// 上の段・下の段に分けて印刷する欄（商品名と規格、数量と単位、備考1と備考2）は、それぞれ別の項目で持つ。
export type InvoiceLine = {
  date: Date;
  voucherNo: string;
  name: string | null;
  spec: string | null;
  quantity: Amount | null;
  unit: string | null;
  price: Amount | null;
  amount: Amount | null;
  note: string | null;
  note2: string | null;
};

export type InvoiceLayoutData = {
  customerCode: string;
  customerName: string;
  customerHonorific: string | null;
  customerPostalCode: string | null;
  customerAddress: string;
  periodTo: Date;
  previousBalance: Amount;
  receiptAmount: Amount;
  salesAmount: Amount;
  taxAmount: Amount;
  billedAmount: Amount;
  taxRates: number[]; // 明細の売上伝票の消費税率（重複なし）
  lines: InvoiceLine[];
  draft: boolean;
};

type Company = Parameters<typeof slipCompanyHtml>[0] & { invoice_registration_no: string | null };
type OwnBank = { name: string; branch_name: string | null; account_type: string | null; account_number: string | null } | null;

// 「12/21」の形（明細の日付）
function monthDay(d: Date): string {
  return slashDate(d).slice(5);
}

// 半角の数字・%を全角にする（見本の「消費税率１０％」と同じ表記）
function toFullWidth(s: string): string {
  return s.replace(/[0-9%.]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
}

// 「下記の明細は消費税率１０％対象となります。」の行。税率が複数あるときは「８％・１０％」のように並べる。
function taxRateNote(rates: number[]): string {
  if (rates.length === 0) return "";
  const list = [...rates].sort((a, b) => a - b).map((r) => toFullWidth(`${Number(r)}%`)).join("・");
  return `下記の明細は消費税率${list}対象となります。`;
}

// 振込先の表記（見本: 「振込先　北國銀行森本支店(普)170498」）。預金種目は「普通」→「普」、「当座」→「当」と1文字にする。
function bankLine(bank: OwnBank): string {
  if (!bank) return "";
  const type = bank.account_type?.trim() ?? "";
  const shortType = type === "普通" || type === "当座" ? type.slice(0, 1) : type;
  const branch = bank.branch_name ? `${bank.branch_name}${bank.branch_name.endsWith("支店") ? "" : "支店"}` : "";
  return `振込先　${bank.name}${branch}${shortType ? `(${shortType})` : ""}${bank.account_number ?? ""}`;
}

function chunk<T>(arr: T[], size: number): T[][] {
  if (arr.length === 0) return [[]];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function lineRow(l: InvoiceLine | undefined): string {
  if (!l) return `<tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`;
  const qty = l.quantity !== null && l.quantity !== undefined ? qtyStr(l.quantity) : "";
  return `
    <tr>
      <td class="c">${monthDay(l.date)}</td>
      <td class="c">${fitText(l.voucherNo, inner(COLS.no), FONT_PX)}</td>
      <td class="two">
        <div>${fitText(l.name, inner(COLS.name), FONT_PX)}</div>
        <div>${fitText(l.spec, inner(COLS.name), FONT_PX)}</div>
      </td>
      <td class="two r">
        <div>${fitText(qty, inner(COLS.qty), FONT_PX)}</div>
        <div>${fitText(l.unit, inner(COLS.qty), FONT_PX)}</div>
      </td>
      <td class="two r"><div>${l.price !== null && l.price !== undefined ? fitText(unitPriceStr(l.price), inner(COLS.price), FONT_PX) : ""}</div></td>
      <td class="two r"><div>${l.amount !== null && l.amount !== undefined ? fitText(yen(l.amount), inner(COLS.amount), FONT_PX) : ""}</div></td>
      <td class="two">
        <div>${fitText(l.note, inner(COLS.note), FONT_PX)}</div>
        <div>${fitText(l.note2, inner(COLS.note), FONT_PX)}</div>
      </td>
    </tr>`;
}

function pageHtml(data: InvoiceLayoutData, company: Company | null, bank: OwnBank, lines: InvoiceLine[], pageNo: number): string {
  const rows: string[] = [];
  for (let i = 0; i < INVOICE_LINES_PER_PAGE; i++) rows.push(lineRow(lines[i]));

  const carryOver = Number(data.previousBalance) - Number(data.receiptAmount);
  const summary = [
    ["前回御請求額", yen(data.previousBalance)],
    ["御入金額", yen(data.receiptAmount)],
    ["差引繰越額", yen(carryOver)],
    ["当月御買上額", yen(data.salesAmount)],
    ["消費税額", yen(data.taxAmount)],
    ["当月御請求額", yen(data.billedAmount)],
  ];
  const sumColMm = TABLE_WIDTH_MM / summary.length;
  const greeting = [taxRateNote(data.taxRates), "毎度ありがとうございます、下記の通り御請求申し上げます。"].filter(Boolean);

  return `
    <div class="iv-page">
      ${data.draft ? `<div class="iv-draft">請求更新前の仮の請求書です（請求更新までに売上・入金が増減すると金額が変わります）</div>` : ""}
      <div class="iv-title">請　求　書</div>
      <table class="iv-minibox">
        <tr><th>日　付</th><th>得意先</th><th>ページ</th></tr>
        <tr><td>${slashDate(data.periodTo)}</td><td>${escapeHtml(data.customerCode)}</td><td>${pageNo}</td></tr>
      </table>
      ${company?.invoice_registration_no ? `<div class="iv-regno">登録番号:${escapeHtml(company.invoice_registration_no)}</div>` : ""}
      <div class="iv-zip">${data.customerPostalCode ? `〒${escapeHtml(data.customerPostalCode)}` : ""}</div>
      <div class="iv-addr">${fitText(data.customerAddress, 68, FONT_PX)}</div>
      <div class="iv-cust"><span>${fitText(data.customerName, 56, FONT_PX)}</span><span>${escapeHtml(data.customerHonorific?.trim() || "御中")}</span></div>
      <div class="iv-company sc-company">${slipCompanyHtml(company)}</div>
      <div class="iv-bank">${escapeHtml(bankLine(bank))}</div>
      <div class="iv-greeting">${greeting.map((g) => `<div>${escapeHtml(g)}</div>`).join("")}</div>
      <table class="iv-summary">
        <colgroup>${summary.map(() => `<col style="width:${sumColMm}mm">`).join("")}</colgroup>
        <tr>${summary.map(([label]) => `<th>${label}</th>`).join("")}</tr>
        <tr>${summary.map(([, v], i) => `<td${i === summary.length - 1 ? ` class="total"` : ""}>${v}</td>`).join("")}</tr>
      </table>
      <table class="iv-lines">
        <colgroup>${[COLS.date, COLS.no, COLS.name, COLS.qty, COLS.price, COLS.amount, COLS.note].map((w) => `<col style="width:${w}mm">`).join("")}</colgroup>
        <thead><tr><th>日付</th><th>伝票No</th><th>商　品　名 / 規　格</th><th>数量/単位</th><th>単　価</th><th>金　額</th><th>備　考</th></tr></thead>
        <tbody>${rows.join("")}</tbody>
      </table>
    </div>`;
}

// 位置はすべてA4用紙の左上からのmm（見本のスキャンを実測）。
// 外側の左右の縦罫線は、見本と同じく引かない（納品書と同じ）。見出しの段と、明細の偶数行には網掛けをする。
const INVOICE_STYLE = `
  ${SLIP_BASE_STYLE}
  .iv-page { position: relative; width: 210mm; height: 297mm; overflow: hidden; page-break-after: always; font-size: ${FONT_PX}px; font-family: ${INVOICE_FONT}; }
  .iv-page:last-child { page-break-after: auto; }
  .iv-page > * { position: absolute; }
  .iv-draft { left: 10.3mm; top: 5mm; font-size: 11.5px; }
  .iv-title { left: 108.5mm; top: 12.6mm; width: 36mm; height: 10.3mm; line-height: 10.3mm; text-align: center; font-size: 28px; font-weight: 700; border-bottom: 0.3mm solid #000; white-space: nowrap; }
  .iv-minibox { left: 149mm; top: 12.4mm; width: 53mm; border-collapse: collapse; table-layout: fixed; }
  .iv-minibox th, .iv-minibox td { border: 0.3mm solid #000; text-align: center; padding: 0; white-space: nowrap; }
  .iv-minibox tr > :first-child { border-left: none; }
  .iv-minibox tr > :last-child { border-right: none; }
  .iv-minibox th { height: 4.5mm; font-size: ${SMALL_PX}px; background: ${SHADE_HEAD}; }
  .iv-minibox td { height: 6.3mm; }
  .iv-minibox th:nth-child(1) { width: 25.4mm; } .iv-minibox th:nth-child(2) { width: 15.5mm; } .iv-minibox th:nth-child(3) { width: 12.1mm; }
  .iv-regno { left: 149.3mm; top: 24.2mm; font-size: ${SMALL_PX}px; white-space: nowrap; }
  .iv-zip { left: 27.8mm; top: 29.2mm; }
  .iv-addr { left: 27.3mm; top: 37.4mm; min-width: 66mm; height: 4.4mm; line-height: 4.4mm; border-bottom: 0.25mm solid #000; padding-right: 2mm; white-space: nowrap; }
  .iv-cust { left: 27.3mm; top: 47.8mm; min-width: 66mm; height: 4.4mm; line-height: 4.4mm; display: flex; justify-content: space-between; gap: 4mm; border-bottom: 0.25mm solid #000; white-space: nowrap; }
  .iv-company { right: 8.4mm; top: 42.6mm; }
  .iv-company.sc-company { font-size: ${FONT_PX}px; line-height: 5mm; }
  .iv-company .sc-form { font-size: ${SMALL_PX}px; }
  .iv-company .sc-body { font-size: 19px; }
  .iv-company .sc-name { margin-bottom: 0; }
  .iv-bank { right: 8.4mm; top: 64.3mm; font-size: ${SMALL_PX}px; white-space: nowrap; }
  .iv-greeting { left: 12.4mm; top: 72.3mm; font-size: ${SMALL_PX}px; line-height: 3.4mm; white-space: nowrap; }
  .iv-summary, .iv-lines { left: ${TABLE_LEFT_MM}mm; width: ${TABLE_WIDTH_MM}mm; border-collapse: collapse; table-layout: fixed; }
  .iv-summary { top: 79.9mm; border-top: 0.4mm solid #000; border-bottom: 0.4mm solid #000; }
  .iv-summary th, .iv-summary td { border: 0.3mm solid #000; padding: 0 1.5mm; white-space: nowrap; }
  .iv-summary th { height: 8.4mm; font-size: ${HEAD_PX}px; background: ${SHADE_HEAD}; text-align: center; }
  .iv-summary td { height: 10.5mm; text-align: right; font-size: ${HEAD_PX}px; }
  .iv-summary td.total { font-weight: 700; }
  .iv-lines { top: 101.2mm; border-top: 0.4mm solid #000; border-bottom: 0.4mm solid #000; }
  .iv-lines th, .iv-lines td { border: 0.3mm solid #000; padding: 0 1.2mm; overflow: hidden; white-space: nowrap; }
  .iv-lines th { height: 8.1mm; font-size: ${HEAD_PX}px; background: ${SHADE_HEAD}; text-align: center; }
  .iv-lines td { height: 8.4mm; vertical-align: top; padding-top: 0.25mm; line-height: 4mm; }
  .iv-lines tbody tr:nth-child(even) td { background: ${SHADE_ROW}; }
  .iv-lines td.two > div { height: 4mm; line-height: 4mm; overflow: hidden; }
  .iv-summary tr > :first-child, .iv-lines tr > :first-child { border-left: none; }
  .iv-summary tr > :last-child, .iv-lines tr > :last-child { border-right: none; }
  .c { text-align: center; }
  .r { text-align: right; }
`;

export function invoiceHtml(data: InvoiceLayoutData, company: Company | null, bank: OwnBank): string {
  const pages = chunk(data.lines, INVOICE_LINES_PER_PAGE);
  const bodyHtml = pages.map((lines, i) => pageHtml(data, company, bank, lines, i + 1)).join("");
  const title = `請求書${data.draft ? "_仮" : ""}_${data.customerCode}_${slashDate(data.periodTo).replace(/\//g, "-")}`;
  return pdfPage({ title, bodyHtml, extraStyle: INVOICE_STYLE });
}
