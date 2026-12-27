"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { insertPurchaseVoucher, validatePurchaseInput, type PurchaseVoucherInput } from "@/lib/purchase-voucher-save";
import { applyTemplateToDrafts, createDraftsFromPdf } from "@/lib/scan-import/drafts";
import { ScanReadError } from "@/lib/scan-import/extract";

// スキャンした仕入伝票の取り込み（/scan-import）の操作

// 読み取りのAPIに送れる大きさの上限（1回32MB。PDFは送るときに約1.35倍になる）に収まるようにする
const MAX_PDF_BYTES = 20 * 1024 * 1024;

export type ScanUploadResult = { fileId?: string; count?: number; message?: string };

export async function uploadScanPdfAction(formData: FormData): Promise<ScanUploadResult> {
  const user = await getCurrentUser();
  if (!user) return { message: "ログインが必要です。" };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { message: "スキャンした仕入伝票のPDFを選択してください。" };
  if (file.size > MAX_PDF_BYTES) return { message: "PDFが大きすぎます（20MBまで）。何回かに分けてスキャンしてください。" };

  try {
    const { fileId, count } = await createDraftsFromPdf(file.name, Buffer.from(await file.arrayBuffer()), user.id);
    revalidatePath("/scan-import");
    if (count === 0) {
      return { fileId: fileId.toString(), count, message: "PDFから仕入伝票を見つけられませんでした。" };
    }
    return { fileId: fileId.toString(), count };
  } catch (e) {
    if (e instanceof ScanReadError) return { message: e.message };
    return { message: `読み取りに失敗しました: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function setDraftDiscardedAction(id: string, discarded: boolean): Promise<{ error?: string }> {
  if (!(await getCurrentUser())) return { error: "ログインが必要です。" };
  const result = await prisma.scan_purchase_drafts.updateMany({
    where: { id: BigInt(id), status: discarded ? "draft" : "discarded" },
    data: { status: discarded ? "discarded" : "draft", updated_at: new Date() },
  });
  if (result.count === 0) return { error: "この下書きは既に登録済みか、状態が変わっています。画面を開き直してください。" };
  revalidatePath("/scan-import");
  revalidatePath(`/scan-import/${id}`);
  return {};
}

/**
 * 確認画面で直した内容で仕入伝票を登録し、下書きを「登録済み」にする（同じトランザクションで行う）。
 * 同じ下書きを2つの画面から同時に登録しても、仕入伝票が2件できないようにしている。
 */
export async function registerScanDraftAction(
  draftId: string,
  input: PurchaseVoucherInput,
  supplierVoucherNo: string | null,
): Promise<{ id?: string; error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "ログインが必要です。" };

  const draft = await prisma.scan_purchase_drafts.findUnique({ where: { id: BigInt(draftId) } });
  if (!draft) return { error: "取り込みの下書きが見つかりません。" };
  if (draft.status !== "draft") return { error: "この伝票は既に登録済みか、取り込まないことにした伝票です。" };

  const validationError = await validatePurchaseInput(input);
  if (validationError) return { error: validationError };
  const svn = supplierVoucherNo?.trim().slice(0, 40) || null;

  try {
    const voucherId = await insertPurchaseVoucher(input, user.id, async (tx, createdId) => {
      const updated = await tx.scan_purchase_drafts.updateMany({
        where: { id: draft.id, status: "draft" },
        data: {
          status: "registered",
          purchase_voucher_id: createdId,
          supplier_code: input.supplier_code,
          voucher_date: new Date(input.voucher_date),
          supplier_voucher_no: svn,
          registered_at: new Date(),
          updated_at: new Date(),
        },
      });
      if (updated.count === 0) throw new Error("この伝票は、ほかの画面で先に登録されました。");
    }, { scan_import_no: draft.import_no, supplier_voucher_no: svn });
    revalidatePath("/scan-import");
    revalidatePath("/purchase-vouchers");
    return { id: voucherId.toString() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "登録に失敗しました。" };
  }
}

// ---------------------------------------------------------------------------
// 伝票の種類（テンプレート）

export type TemplateInput = {
  name: string;
  supplier_code: string;
  match_names: string;
  match_phones: string;
  reading_notes: string;
  is_active: boolean;
};

const cleanLines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => x !== "")
    .join("\n");

/**
 * テンプレートを登録・変更する。保存したあと、まだ登録していない下書きで、どの種類にも当てはまっていなかったもののうち
 * このテンプレートに当てはまるものにも当てはめる（fromDraftId の下書きには、会社名が少し違っても当てはめる）。
 */
export async function saveTemplateAction(
  id: string | null,
  input: TemplateInput,
  fromDraftId?: string | null,
): Promise<{ id?: string; applied?: number; error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "ログインが必要です。" };

  const name = input.name.trim().slice(0, 60);
  const supplierCode = input.supplier_code.trim();
  const matchNames = cleanLines(input.match_names);
  const matchPhones = cleanLines(input.match_phones);
  if (!name) return { error: "テンプレートの名前を入力してください。" };
  if (!supplierCode) return { error: "仕入先を選んでください。" };
  if (!matchNames && !matchPhones) return { error: "伝票に印字された会社名か電話番号を、1つ以上入力してください。" };
  const supplier = await prisma.suppliers.findUnique({ where: { code: supplierCode }, select: { code: true } });
  if (!supplier) return { error: "指定された仕入先が見つかりません。" };

  const data = {
    name,
    supplier_code: supplierCode,
    match_names: matchNames,
    match_phones: matchPhones,
    reading_notes: input.reading_notes.trim() || null,
    is_active: input.is_active,
    updated_at: new Date(),
  };
  const saved = id
    ? await prisma.scan_voucher_templates.update({ where: { id: Number(id) }, data })
    : await prisma.scan_voucher_templates.create({ data: { ...data, created_by: user.id } });

  let applied = 0;
  if (saved.is_active) {
    if (fromDraftId && /^\d+$/.test(fromDraftId)) {
      const r = await prisma.scan_purchase_drafts.updateMany({
        where: { id: BigInt(fromDraftId), status: "draft" },
        data: { template_id: saved.id, supplier_code: saved.supplier_code, updated_at: new Date() },
      });
      applied += r.count;
    }
    applied += await applyTemplateToDrafts(saved);
  }
  revalidatePath("/scan-import");
  revalidatePath("/scan-import/templates");
  return { id: String(saved.id), applied };
}
