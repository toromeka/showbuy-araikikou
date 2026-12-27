import { QUOTATION_ROWS_PER_PAGE, quotationLineKind } from "@/lib/quotation-rules";
import { emWidth, escapeHtml, fitText, jpDate, pdfPage, qtyStr, slipCompanyHtml, SLIP_BASE_STYLE, unitPriceStr, yen } from "@/lib/pdf";

// 見積書の用紙のレイアウト（DBに触れない部分）。src/lib/print/quotation.ts から使う。
// 2026-12 に、今お使いの御見積書（旧システムで印刷したものをスキャンしたPDF）を実測して作り直した。
// 白紙に罫線も含めてすべて印刷する前提で、各部の位置はA4用紙の左上からのmmで固定している（余白0で出力）。
// 顧客向けの帳票なので、原価・粗利は印刷しない。印鑑は手で押すため、右上に押印用の枠だけを印刷する。
//
// 明細は1枚21行の固定枠。見本と同じく、明細の行には次の4種類がある。
//   ・商品の行     … 数量か単価が入っている行。商品名と規格は1行に収まれば並べ、収まらなければ2段にする
//   ・注記の行     … 数量も単価も無い行（「現在在庫：3ｾｯﾄのみ有」など）。文字だけを印刷する
//   ・空行         … 何も入っていない行。Noだけを印刷する（見本の3行目）
//   ・見出しの行   … 階層タイプの見積の見出し（太字）
// 最後の明細の次の行に「※ 合 計 ※」と合計金額を印刷する。21行に収まらない場合は複数枚に分け、合計は最後の枚に印刷する。


// 本文の文字の大きさ（見本の実測で漢字の高さ約3.4mm＝約11pt）
const FONT_PX = 14.5;
const PX_PER_MM = 96 / 25.4;

// 明細の表（見本の実測）。左から No・商品名／規格・数量・単位・単価・金額
const TABLE = { left: 16.4, top: 100.6, headH: 8.5, rowH: 8.49 };
const COLS = { no: 8.4, name: 79.5, qty: 23.9, unit: 11.7, price: 30.5, amount: 30.6 };
const TABLE_WIDTH = COLS.no + COLS.name + COLS.qty + COLS.unit + COLS.price + COLS.amount;
const CELL_PAD = 2; // 欄の左右の余白（mm）
const NAME_INNER = COLS.name - CELL_PAD * 2;

type Amount = { toString(): string } | number;

export type QuotationPrintLine = {
  level: number; // 0=明細, 1〜=階層タイプの見出し
  name: string | null;
  spec: string | null;
  quantity: Amount | null;
  unit: string | null;
  price: Amount | null;
  amount: Amount | null;
};

export type QuotationLayoutData = {
  voucherNo: string;
  date: Date;
  customerName: string;
  customerHonorific: string | null;
  counterpartStaff: string | null;
  totalAmount: Amount;
  projectName1: string | null;
  projectName2: string | null;
  deliveryPlace: string | null;
  paymentTerms: string | null;
  deliveryTerms: string | null;
  freightTerms: string | null;
  validUntil: string | null;
  remarks: string | null;
  taxIncluded: boolean;
  lines: QuotationPrintLine[];
};

type Company = Parameters<typeof slipCompanyHtml>[0];

export function quotationRowKind(l: QuotationPrintLine) {
  return quotationLineKind({
    level: l.level,
    name: l.name,
    spec: l.spec,
    quantity: l.quantity == null ? null : Number(l.quantity),
    hasPrice: l.price != null,
  });
}

const LEGAL_FORMS = ["有限会社", "株式会社", "合同会社", "合資会社", "合名会社"];

// 字間を均等に空けて、決まった幅に文字を並べる（見本の「有 限 会 社」「荒 井 機 工」「金 沢 市 …」）
function spread(text: string): string {
  return [...text].map((ch) => `<span>${escapeHtml(ch)}</span>`).join("");
}

// 右上の自社の表記。見本どおり、1行目に「有限会社」（小さく）と社名（太字）を字間を空けて並べ、
// 2行目に〒と住所（住所は字間を空ける）、3・4行目にTEL・FAXを左をそろえて印刷する。
// 表記は自社情報の画面で登録した文字をそのまま使う。
function companyHtml(company: Company): string {
  if (!company) return "";
  const name = company.company_name.trim();
  const form = LEGAL_FORMS.find((f) => name.startsWith(f));
  const body = (form ? name.slice(form.length) : name).trim().replace(/\s+/g, "");
  const addr = [company.address1, company.address2].filter(Boolean).join("").replace(/\s+/g, "");
  const tel = (v: string) => (/^[0-9０-９]/.test(v) ? ` ${escapeHtml(v)}` : escapeHtml(v));
  return `
    ${form ? `<div class="co-form">${spread(form)}</div>` : ""}
    <div class="co-name"${form ? "" : ' style="left:140.3mm;width:59.4mm"'}>${spread(body)}</div>
    ${company.postal_code ? `<div class="co-postal">〒${escapeHtml(company.postal_code)}</div>` : ""}
    ${addr ? `<div class="co-addr"${company.postal_code ? "" : ' style="left:140.5mm;width:58mm"'}>${spread(addr)}</div>` : ""}
    ${company.phone ? `<div class="co-tel">TEL${tel(company.phone)}</div>` : ""}
    ${company.fax ? `<div class="co-fax">FAX${tel(company.fax)}</div>` : ""}`;
}

// 商品名と規格。1行に並べて収まるなら「商品名 規格」の1行、収まらなければ上下2段にする
function nameCellHtml(name: string | null, spec: string | null): string {
  const n = name?.trim() ?? "";
  const s = spec?.trim() ?? "";
  if (!s || !n) return `<div>${fitText(n || s, NAME_INNER, FONT_PX)}</div>`;
  const oneLine = `${n} ${s}`;
  const maxEm = (NAME_INNER * PX_PER_MM) / FONT_PX;
  if (emWidth(oneLine) <= maxEm) return `<div>${escapeHtml(oneLine)}</div>`;
  return `<div class="two"><div>${fitText(n, NAME_INNER, FONT_PX)}</div><div>${fitText(s, NAME_INNER, FONT_PX)}</div></div>`;
}

// 得意先名の後ろの敬称。未設定のとき、または旧システムから数字のコードのまま移ってきたときは「御中」
export function honorificText(h: string | null | undefined): string {
  const t = h?.trim() ?? "";
  return !t || /^[0-9０-９]+$/.test(t) ? "御中" : t;
}

type Row = { kind: "line"; line: QuotationPrintLine } | { kind: "total" };

function rowHtml(row: Row | undefined, no: number, total: Amount): string {
  if (!row) return `<tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>`;
  if (row.kind === "total") {
    return `<tr><td class="c">${no}</td><td class="total-label">※　合　　計　※</td><td></td><td></td><td></td><td class="r">${yen(total)}</td></tr>`;
  }
  const l = row.line;
  const kind = quotationRowKind(l);
  if (kind === "blank") return `<tr><td class="c">${no}</td><td></td><td></td><td></td><td></td><td></td></tr>`;
  if (kind === "heading") {
    const indent = (l.level - 1) * 3;
    return `<tr><td class="c">${no}</td><td class="name heading" style="padding-left:${CELL_PAD + indent}mm">${fitText(l.name, NAME_INNER - indent, FONT_PX)}</td><td></td><td></td><td></td><td></td></tr>`;
  }
  if (kind === "note") {
    return `<tr><td class="c">${no}</td><td class="name">${nameCellHtml(l.name, l.spec)}</td><td></td><td></td><td></td><td></td></tr>`;
  }
  return `<tr>
    <td class="c">${no}</td>
    <td class="name">${nameCellHtml(l.name, l.spec)}</td>
    <td class="r">${qtyStr(l.quantity)}</td>
    <td class="r">${fitText(l.unit, COLS.unit - CELL_PAD * 2, FONT_PX)}</td>
    <td class="r">${l.price != null ? unitPriceStr(l.price) : ""}</td>
    <td class="r">${l.amount != null ? yen(l.amount) : ""}</td>
  </tr>`;
}

// 横線（下線・罫線）を1本引く
function hline(x0: number, x1: number, y: number, weight = 0.3): string {
  return `<div class="hl" style="left:${x0}mm;top:${y - weight / 2}mm;width:${x1 - x0}mm;border-top-width:${weight}mm"></div>`;
}

export function quotationHtml(data: QuotationLayoutData, company: Company): string {
  const rows: Row[] = [...data.lines.map((line) => ({ kind: "line" as const, line })), { kind: "total" as const }];
  const pages: Row[][] = [];
  for (let i = 0; i < rows.length; i += QUOTATION_ROWS_PER_PAGE) pages.push(rows.slice(i, i + QUOTATION_ROWS_PER_PAGE));
  const totalPages = pages.length;

  const cond = (left: number, bottom: number, width: number, label: string, value: string | null) =>
    `<div class="cond" style="left:${left}mm;top:${bottom - 3.6}mm;width:${width}mm">${label}：${fitText(value, width - emWidth(label + "：") * 3.84 - 2, FONT_PX)}</div>`;

  const bodyHtml = pages
    .map((pageRows, pageIndex) => {
      const rowsHtml = Array.from({ length: QUOTATION_ROWS_PER_PAGE }, (_, i) =>
        rowHtml(pageRows[i], pageIndex * QUOTATION_ROWS_PER_PAGE + i + 1, data.totalAmount),
      ).join("");
      const contact = data.counterpartStaff?.trim();
      const p1 = data.projectName1?.trim() ?? "";
      const p2 = data.projectName2?.trim() ?? "";
      // 案件名は下線の上の1行。2行目があるときは、その上にもう1行印刷する
      const projectLines = p2 ? [p1, p2] : [p1];
      return `
    <div class="q-page">
      <div class="q-title"><span>御</span><span>見</span><span>積</span><span>書</span></div>
      ${hline(72.6, 136.8, 26.4, 0.4)}
      <div class="q-no">No. ${escapeHtml(data.voucherNo)}</div>
      ${hline(177.3, 199.5, 22.6)}
      <div class="q-date">${jpDate(data.date)}</div>
      ${hline(165.5, 199.3, 28.8)}
      ${totalPages > 1 ? `<div class="q-pageno">${pageIndex + 1} ／ ${totalPages} 枚</div>` : ""}

      <div class="q-cust">${fitText(data.customerName, 68, 19.5)}</div>
      <div class="q-hon">${escapeHtml(honorificText(data.customerHonorific))}</div>
      ${hline(17.1, 97.9, 45.4)}
      ${contact ? `<div class="q-contact">${fitText(contact, 60, 18.5)} 様</div>` : ""}
      <div class="q-amount-label">御見積金額</div>
      <div class="q-amount">¥${yen(data.totalAmount)}-</div>
      ${hline(17.0, 86.0, 62.3)}

      ${companyHtml(company)}
      <div class="q-seals"><div></div><div></div><div></div></div>

      ${projectLines
        .map((t, i) => `<div class="q-project" style="top:${75.2 - (projectLines.length - 1 - i) * 4.6}mm">${fitText(t, 128, FONT_PX)}</div>`)
        .join("")}
      ${hline(16.8, 200.9, 79.3)}
      ${cond(18.6, 85.4, 88, "受渡場所", data.deliveryPlace)}
      ${cond(18.6, 91.8, 88, "支払条件", data.paymentTerms)}
      ${cond(111.2, 85.4, 89, "納　　期", data.deliveryTerms)}
      ${cond(111.2, 91.8, 89, "荷造運賃", data.freightTerms)}
      ${cond(111.2, 98.3, 89, "有効期限", data.validUntil)}
      ${hline(16.9, 107.8, 85.7)}
      ${hline(109.7, 200.7, 85.7)}
      ${hline(16.8, 107.8, 92.1)}
      ${hline(109.8, 200.7, 92.1)}
      ${hline(109.7, 200.8, 98.6)}

      <table class="q-table">
        <colgroup>${Object.values(COLS)
          .map((w) => `<col style="width:${w}mm">`)
          .join("")}</colgroup>
        <thead><tr><th>No</th><th>商　品　名 / 規　格</th><th>数　量</th><th>単位</th><th>単　価</th><th>金　額</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="q-tax-note">※　上記価格には消費税は${data.taxIncluded ? "含まれております" : "含まれておりません"}</div>
      ${data.remarks?.trim() ? `<div class="q-remarks">備考：${fitText(data.remarks.trim(), 78, FONT_PX)}</div>` : ""}
    </div>`;
    })
    .join("");

  const style = `
    ${SLIP_BASE_STYLE}
    .q-page { position: relative; width: 210mm; height: 297mm; overflow: hidden; page-break-after: always; font-size: ${FONT_PX}px; line-height: 1; }
    .q-page:last-child { page-break-after: auto; }
    .q-page > * { position: absolute; white-space: nowrap; }
    .hl { height: 0; border-top: 0.3mm solid #000; }
    .q-title { left: 72.6mm; top: 19.4mm; width: 64.2mm; padding: 0 0.6mm; display: flex; justify-content: space-between; font-size: 24px; font-weight: 700; }
    .q-no { right: 12.6mm; top: 18.6mm; }
    .q-date { right: 11.6mm; top: 24.8mm; letter-spacing: 0.12mm; }
    .q-pageno { right: 11.6mm; top: 30.5mm; font-size: 12px; }
    .q-cust { left: 17mm; top: 39.8mm; font-size: 19.5px; }
    .q-hon { right: 112.6mm; top: 39.8mm; font-size: 19.5px; }
    .q-contact { right: 117.3mm; top: 46.4mm; font-size: 18.5px; }
    .q-amount-label { left: 17mm; top: 56.9mm; font-size: 18.5px; font-weight: 700; }
    .q-amount { right: 127.4mm; top: 56.9mm; font-size: 18.5px; font-weight: 700; }
    .co-form, .co-name, .co-addr { display: flex; justify-content: space-between; }
    .co-form { left: 140.3mm; top: 42.5mm; width: 17.6mm; font-size: 13px; }
    .co-name { left: 162.6mm; top: 41.95mm; width: 37.2mm; font-size: 19px; font-weight: 700; }
    .co-postal { left: 140.4mm; top: 49.1mm; font-size: 13.5px; letter-spacing: 0.1mm; }
    .co-addr { left: 161.8mm; top: 49.1mm; width: 36.8mm; font-size: 13.5px; }
    .co-tel { left: 162mm; top: 53.2mm; font-size: 14.4px; }
    .co-fax { left: 162mm; top: 57.4mm; font-size: 14.4px; }
    .q-seals { left: 148.4mm; top: 62.3mm; width: 50.7mm; height: 15.1mm; display: flex; border: 0.3mm solid #000; }
    .q-seals div { flex: 1; border-left: 0.3mm solid #000; }
    .q-seals div:first-child { border-left: none; }
    .q-project { left: 18.6mm; }
    .cond { overflow: hidden; }
    .q-table { left: ${TABLE.left}mm; top: ${TABLE.top}mm; width: ${TABLE_WIDTH}mm; border-collapse: collapse; table-layout: fixed; }
    .q-table th, .q-table td { border: 0.3mm solid #000; height: ${TABLE.rowH}mm; padding: 0 ${CELL_PAD}mm; overflow: hidden; vertical-align: middle; }
    .q-table th { height: ${TABLE.headH}mm; text-align: center; font-weight: 400; }
    .q-table td.name .two { line-height: 1.02; }
    .q-table td.heading { font-weight: 700; }
    .q-table td.total-label { padding-left: 9.6mm; }
    .q-tax-note { left: 24.8mm; top: 288.6mm; letter-spacing: 0.06mm; }
    .q-remarks { left: 112mm; top: 288.6mm; }
    .c { text-align: center; }
    .r { text-align: right; }
  `;

  return pdfPage({ title: `見積書_${data.voucherNo}`, bodyHtml, extraStyle: style });
}
