import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { countPdfPages, readScannedPdf } from "@/lib/scan-import/extract";
import { matchSupplier } from "@/lib/scan-import/supplier-match";
import { matchTemplate, splitLines, type TemplateForMatch } from "@/lib/scan-import/template-match";
import type { ScannedLine } from "@/lib/scan-import/types";

// アップロードされたPDFを読み取り、伝票1枚ごとに下書き（scan_purchase_drafts）として保存する。
// 読み取り結果はそのまま仕入伝票にはせず、確認画面で人が見て直してから登録する。

export const DRAFT_STATUS_LABEL: Record<string, string> = {
  draft: "未登録",
  registered: "登録済み",
  discarded: "取り込まない",
};

// 取込番号（通し番号）。伝票1枚ごとに、読み取った時点で S000001 から順に振る（voucher_sequences の種別 scan_import）
export const IMPORT_NO_PREFIX = "S";
export const formatImportNo = (n: bigint | number) => IMPORT_NO_PREFIX + n.toString().padStart(6, "0");

export async function createDraftsFromPdf(
  fileName: string,
  pdf: Buffer,
  userId: string | null,
): Promise<{ fileId: bigint; count: number }> {
  const templates = await prisma.scan_voucher_templates.findMany({
    where: { is_active: true },
    orderBy: { id: "asc" },
    select: { id: true, name: true, supplier_code: true, match_names: true, match_phones: true, reading_notes: true },
  });
  // テンプレートに残した読み取りのメモを、読み取りの指示に足す（どの会社の伝票かは読んでみるまで分からないため、会社名と一緒に渡す）
  const hints = templates
    .filter((t) => t.reading_notes?.trim())
    .map((t) => ({ company: splitLines(t.match_names)[0] ?? t.name, note: t.reading_notes!.trim() }));
  const vouchers = await readScannedPdf(pdf, hints);

  const suppliers = await prisma.suppliers.findMany({
    where: { is_active: true },
    select: { code: true, name1: true, name2: true, short_name: true, phone: true, fax: true },
  });

  return prisma.$transaction(async (tx) => {
    const file = await tx.scan_import_files.create({
      data: {
        file_name: fileName.slice(0, 200),
        pdf: new Uint8Array(pdf),
        page_count: countPdfPages(pdf),
        uploaded_by: userId,
      },
    });
    // 取込番号をまとめて確保する（このトランザクションが失敗すれば番号も戻るので、欠番にならない）
    let lastNo = BigInt(0);
    if (vouchers.length > 0) {
      const seq = await tx.voucher_sequences.upsert({
        where: { voucher_type: "scan_import" },
        update: { last_number: { increment: vouchers.length } },
        create: { voucher_type: "scan_import", last_number: vouchers.length },
      });
      lastNo = BigInt(seq.last_number);
    }
    const firstNo = lastNo - BigInt(vouchers.length) + BigInt(1);
    for (const [i, v] of vouchers.entries()) {
      const read = { name: v.supplier_name, phone: v.supplier_phone };
      const template = matchTemplate(read, templates);
      const match = template ? { code: template.supplier_code } : matchSupplier(read, suppliers);
      await tx.scan_purchase_drafts.create({
        data: {
          file_id: file.id,
          import_no: formatImportNo(firstNo + BigInt(i)),
          seq_in_file: i + 1,
          page_from: v.page_from,
          page_to: v.page_to,
          supplier_name_read: v.supplier_name,
          supplier_phone_read: v.supplier_phone,
          supplier_code: match?.code ?? null,
          template_id: template?.id ?? null,
          voucher_date: v.voucher_date ? new Date(v.voucher_date) : null,
          supplier_voucher_no: v.supplier_voucher_no,
          printed_subtotal: v.subtotal,
          printed_tax: v.tax,
          printed_total: v.total,
          lines: v.lines as unknown as Prisma.InputJsonValue,
          reading_notes: v.notes,
          created_by: userId,
        },
      });
    }
    return { fileId: file.id, count: vouchers.length };
  });
}

export function draftLines(json: unknown): ScannedLine[] {
  return Array.isArray(json) ? (json as ScannedLine[]) : [];
}

// 同じ仕入先・同じ先方伝票番号の伝票を、ほかの下書き（取り込まないものを除く）から探す（二重取り込みの確認用）
export async function findSameSupplierVoucherNo(draft: {
  id: bigint;
  supplier_code: string | null;
  supplier_voucher_no: string | null;
}): Promise<{ id: bigint; status: string; purchase_voucher_id: bigint | null }[]> {
  if (!draft.supplier_code || !draft.supplier_voucher_no) return [];
  return prisma.scan_purchase_drafts.findMany({
    where: {
      id: { not: draft.id },
      supplier_code: draft.supplier_code,
      supplier_voucher_no: draft.supplier_voucher_no,
      status: { not: "discarded" },
    },
    select: { id: true, status: true, purchase_voucher_id: true },
    orderBy: { id: "asc" },
  });
}

/**
 * テンプレートを登録・変更したときに、まだ登録していない下書きのうち、どの種類にも当てはまっていなかったもので
 * このテンプレートに当てはまるものに当てはめ、仕入先をテンプレートの仕入先にする。当てはめた件数を返す。
 */
export async function applyTemplateToDrafts(template: TemplateForMatch): Promise<number> {
  const drafts = await prisma.scan_purchase_drafts.findMany({
    where: { status: "draft", template_id: null },
    select: { id: true, supplier_name_read: true, supplier_phone_read: true },
  });
  const ids = drafts
    .filter((d) => matchTemplate({ name: d.supplier_name_read, phone: d.supplier_phone_read }, [template]))
    .map((d) => d.id);
  if (ids.length === 0) return 0;
  const r = await prisma.scan_purchase_drafts.updateMany({
    where: { id: { in: ids }, status: "draft", template_id: null },
    data: { template_id: template.id, supplier_code: template.supplier_code, updated_at: new Date() },
  });
  return r.count;
}
