"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/current-user";
import { executeDailyImport, planDailyImport, type DailyImportPreview } from "@/lib/migration/daily-import";
import { ACCEPTED_TYPES, MAX_FILES, MAX_TOTAL_BYTES, isScanConfigured, runReceiptScan } from "@/lib/receipt-scan/read";
import { ScanVoucherSchema, type ScanResult } from "@/lib/receipt-scan/schema";

export type StartScanResult = { id?: string; message?: string };

// 入金チェックリストのファイルを受け取り、読み取りを始める。読み取りは数分かかるため、画面にはすぐ返して、
// 応答のあと（after）にAIで読み取り、結果をDBに保存する。画面は結果が出るまで数秒ごとに読み直す
export async function startReceiptScan(formData: FormData): Promise<StartScanResult> {
  const me = await getCurrentUser();
  if (!me) return { message: "ログインが必要です。" };
  if (!isScanConfigured()) return { message: "AIのAPIキーが設定されていないため、読み取りできません。" };

  const files = formData.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length === 0) return { message: "入金チェックリストのPDFか画像を選んでください。" };
  if (files.length > MAX_FILES) return { message: `ファイルは一度に${MAX_FILES}個までです。` };
  const bad = files.find((f) => !(ACCEPTED_TYPES as readonly string[]).includes(f.type));
  if (bad) return { message: `「${bad.name}」は読み取れない形式です（PDF・PNG・JPEG・WebPのみ）。` };
  const total = files.reduce((a, f) => a + f.size, 0);
  if (total > MAX_TOTAL_BYTES) {
    return { message: `ファイルが大きすぎます（合計${Math.ceil(total / 1024 / 1024)}MB）。${MAX_TOTAL_BYTES / 1024 / 1024}MB以下に分けてください。` };
  }

  const datas = await Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer())));
  const scan = await prisma.receipt_scans.create({
    data: {
      created_by: me.id,
      receipt_scan_files: {
        create: files.map((f, i) => ({ seq: i + 1, name: f.name.slice(0, 200) || `file${i + 1}`, media_type: f.type, data: datas[i] })),
      },
    },
  });
  after(() => runReceiptScan(scan.id));
  revalidatePath("/receipt-scan");
  return { id: scan.id.toString() };
}

const VouchersInput = z.array(ScanVoucherSchema);

export type ScanImportResult = { preview?: DailyImportPreview; executed?: boolean; message?: string };

async function loadScan(scanId: string) {
  if (!/^\d+$/.test(scanId)) return null;
  return prisma.receipt_scans.findUnique({ where: { id: BigInt(scanId) } });
}

// 画面で直した内容を保存する（読み直したときに、直した内容が残るように）
async function saveEdits(scanId: bigint, result: unknown, vouchers: z.infer<typeof VouchersInput>) {
  const current = (result ?? {}) as ScanResult;
  await prisma.receipt_scans.update({ where: { id: scanId }, data: { result: { ...current, vouchers } } });
}

// 「内容を確認」: 登録済みの伝票番号・締め済みの期間・マスタに無い得意先などを確かめる（まだ登録しない）
export async function previewScanImport(scanId: string, vouchersInput: unknown): Promise<ScanImportResult> {
  if (!(await getCurrentUser())) return { message: "ログインが必要です。" };
  const scan = await loadScan(scanId);
  if (!scan || (scan.status !== "done" && scan.status !== "imported")) return { message: "読み取り結果が見つかりません。" };
  const parsed = VouchersInput.safeParse(vouchersInput);
  if (!parsed.success) return { message: "入力の形が正しくありません。画面を読み直してください。" };
  if (scan.status === "done") await saveEdits(scan.id, scan.result, parsed.data);
  return { preview: (await planDailyImport({ daily: null, receipt: null, scannedVouchers: parsed.data })).preview };
}

// 「この内容で取り込む」: 日計伝票取込と同じ処理で入金伝票を登録する（登録済みの伝票番号は取り込まない）
export async function executeScanImport(scanId: string, vouchersInput: unknown): Promise<ScanImportResult> {
  const me = await getCurrentUser();
  if (!me) return { message: "ログインが必要です。" };
  const scan = await loadScan(scanId);
  if (!scan || scan.status !== "done") return { message: "取り込める読み取り結果がありません（取り込み済みの場合もあります）。" };
  const parsed = VouchersInput.safeParse(vouchersInput);
  if (!parsed.success) return { message: "入力の形が正しくありません。画面を読み直してください。" };
  try {
    await saveEdits(scan.id, scan.result, parsed.data);
    const preview = await executeDailyImport({ daily: null, receipt: null, scannedVouchers: parsed.data }, me.id);
    if (preview.errors.length > 0) return { preview, message: "エラーがあるため取り込みませんでした。" };
    await prisma.receipt_scans.update({ where: { id: scan.id }, data: { status: "imported", imported_at: new Date() } });
    revalidatePath("/", "layout");
    return { preview, executed: true };
  } catch (e) {
    return { message: `取り込みに失敗しました（何も登録されていません）: ${e instanceof Error ? e.message : String(e)}` };
  }
}

// 読み取り結果を削除する（取り込んだ入金伝票は削除しない）
export async function deleteReceiptScan(scanId: string): Promise<{ message?: string }> {
  if (!(await getCurrentUser())) return { message: "ログインが必要です。" };
  if (!/^\d+$/.test(scanId)) return { message: "見つかりません。" };
  await prisma.receipt_scans.delete({ where: { id: BigInt(scanId) } }).catch(() => {});
  revalidatePath("/receipt-scan");
  return {};
}
