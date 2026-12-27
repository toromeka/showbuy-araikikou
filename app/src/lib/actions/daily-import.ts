"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/current-user";
import { decodeCsvBuffer } from "@/lib/csv";
import { executeDailyImport, planDailyImport, type DailyImportFiles, type DailyImportPreview } from "@/lib/migration/daily-import";

export type DailyImportActionResult = {
  preview?: DailyImportPreview;
  executed?: boolean;
  message?: string;
};

async function readCsv(formData: FormData, name: string): Promise<string | null> {
  const file = formData.get(name);
  if (!(file instanceof File) || file.size === 0) return null;
  return decodeCsvBuffer(Buffer.from(await file.arrayBuffer()));
}

// 日計伝票（売上・仕入）のCSV・入金伝票のCSV・支払伝票のCSV。どれか1つだけでもよい
async function readFiles(formData: FormData): Promise<DailyImportFiles | null> {
  const files = {
    daily: await readCsv(formData, "file"),
    receipt: await readCsv(formData, "receipt_file"),
    payment: await readCsv(formData, "payment_file"),
  };
  return files.daily === null && files.receipt === null && files.payment === null ? null : files;
}

const NO_FILE = "日計伝票・入金伝票・支払伝票のCSVのどれか（複数でも可）を選択してください。";

export async function previewDailyImportAction(formData: FormData): Promise<DailyImportActionResult> {
  if (!(await getCurrentUser())) return { message: "ログインが必要です。" };
  const files = await readFiles(formData);
  if (!files) return { message: NO_FILE };
  try {
    return { preview: (await planDailyImport(files)).preview };
  } catch (e) {
    return { message: `ファイルを読み込めませんでした: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function executeDailyImportAction(formData: FormData): Promise<DailyImportActionResult> {
  const user = await getCurrentUser();
  if (!user) return { message: "ログインが必要です。" };
  const files = await readFiles(formData);
  if (!files) return { message: NO_FILE };
  try {
    const preview = await executeDailyImport(files, user.id);
    if (preview.errors.length > 0) return { preview, message: "エラーがあるため取り込みませんでした。" };
    revalidatePath("/", "layout");
    return { preview, executed: true };
  } catch (e) {
    return { message: `取り込みに失敗しました（何も登録されていません）: ${e instanceof Error ? e.message : String(e)}` };
  }
}
