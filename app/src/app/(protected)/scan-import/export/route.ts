import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { DRAFT_STATUS_LABEL, draftLines } from "@/lib/scan-import/drafts";

// スキャンした仕入伝票の読み取り結果をCSVで出力する（明細1行につき1行。取込番号で伝票をまとめられる）
export async function GET(req: Request) {
  const session = await auth();
  if (!session?.user) return new Response("Unauthorized", { status: 401 });

  const status = new URL(req.url).searchParams.get("status") ?? "draft";
  const drafts = await prisma.scan_purchase_drafts.findMany({
    where: ["draft", "registered", "discarded"].includes(status) ? { status } : {},
    orderBy: { id: "asc" },
  });
  const [files, suppliers, vouchers] = await Promise.all([
    prisma.scan_import_files.findMany({
      where: { id: { in: [...new Set(drafts.map((d) => d.file_id))] } },
      select: { id: true, file_name: true },
    }),
    prisma.suppliers.findMany({
      where: { code: { in: [...new Set(drafts.map((d) => d.supplier_code).filter((c): c is string => !!c))] } },
      select: { code: true, name1: true },
    }),
    prisma.purchase_vouchers.findMany({
      where: { id: { in: drafts.map((d) => d.purchase_voucher_id).filter((v): v is bigint => v !== null) } },
      select: { id: true, voucher_no: true },
    }),
  ]);
  const fileName = new Map(files.map((f) => [f.id, f.file_name]));
  const supplierName = new Map(suppliers.map((s) => [s.code, s.name1]));
  const voucherNo = new Map(vouchers.map((v) => [v.id, v.voucher_no]));

  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    "取込番号", "状態", "仕入伝票番号", "ファイル名", "ページ", "読み取った仕入先名", "仕入先コード", "仕入先名",
    "伝票日付", "先方伝票番号", "行", "品名", "規格", "数量", "単位", "単価", "金額", "備考",
    "税抜金額（伝票）", "消費税（伝票）", "合計（伝票）",
  ];
  const out = [header.join(",")];
  for (const d of drafts) {
    const base = [
      d.import_no,
      DRAFT_STATUS_LABEL[d.status] ?? d.status,
      d.purchase_voucher_id !== null ? (voucherNo.get(d.purchase_voucher_id) ?? "") : "",
      fileName.get(d.file_id) ?? "",
      d.page_from ? (d.page_to && d.page_to !== d.page_from ? `${d.page_from}-${d.page_to}` : d.page_from) : "",
      d.supplier_name_read,
      d.supplier_code,
      d.supplier_code ? (supplierName.get(d.supplier_code) ?? "") : "",
      d.voucher_date ? d.voucher_date.toISOString().slice(0, 10).replaceAll("-", "/") : "",
      d.supplier_voucher_no,
    ];
    const tail = [d.printed_subtotal?.toString(), d.printed_tax?.toString(), d.printed_total?.toString()];
    const lines = draftLines(d.lines);
    if (lines.length === 0) out.push([...base, "", "", "", "", "", "", "", "", ...tail].map(esc).join(","));
    lines.forEach((l, i) => {
      out.push(
        [...base, i + 1, l.product_name, l.spec, l.quantity, l.unit, l.unit_price, l.amount, l.note, ...tail].map(esc).join(","),
      );
    });
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return new Response("\ufeff" + out.join("\r\n") + "\r\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="scan-import-${stamp}.csv"`,
    },
  });
}
