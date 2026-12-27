import { readFile } from "node:fs/promises";
import { claudeReaderConfigured, readWithClaude } from "@/lib/scan-import/claude-reader";
import { normalizeScannedVouchers, type ScannedVoucher } from "@/lib/scan-import/types";

// スキャンした仕入伝票のPDFから、伝票ごとの項目を読み取る。
//
// 読み取りは Claude API で行う（claude-reader.ts。環境変数 ANTHROPIC_API_KEY が必要）。
// 方式を変える場合もこのファイルの中だけで切り替えられるようにしてあり、
// 呼び出し側（drafts.ts）は「PDFを渡すと ScannedVoucher の配列が返る」ことだけを前提にしている。
//
// 動作確認用: 環境変数 SCAN_IMPORT_FAKE_RESULT に読み取り結果のJSONファイルのパスを入れると、
// PDFの中身に関係なくそのJSONを読み取り結果として返す（スモークテスト専用。本番では設定しないこと）。

export class ScanReadError extends Error {}

export function scanReaderAvailable(): { ok: boolean; message?: string } {
  if (process.env.SCAN_IMPORT_FAKE_RESULT || claudeReaderConfigured()) return { ok: true };
  return {
    ok: false,
    message:
      "PDFを読み取るためのAPIキーがまだ設定されていません。サーバーの環境変数 ANTHROPIC_API_KEY にAnthropicのAPIキーを設定すると読み取れるようになります。",
  };
}

export type ReadingHint = { company: string; note: string };

export async function readScannedPdf(pdf: Buffer, hints: ReadingHint[] = []): Promise<ScannedVoucher[]> {
  if (!isPdf(pdf)) throw new ScanReadError("PDFファイルではありません。スキャンしたPDFを選んでください。");

  const fakePath = process.env.SCAN_IMPORT_FAKE_RESULT;
  if (fakePath) {
    return normalizeScannedVouchers(JSON.parse(await readFile(fakePath, "utf8")));
  }

  const status = scanReaderAvailable();
  if (!status.ok) throw new ScanReadError(status.message ?? "PDFを読み取れませんでした。");
  try {
    return await readWithClaude(pdf, hints);
  } catch (e) {
    throw new ScanReadError(`PDFを読み取れませんでした: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function isPdf(buf: Buffer): boolean {
  return buf.length > 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-";
}

// PDFのページ数（ページの見出し「/Type /Page」の数を数える簡易な方法。数えられなければ null）
export function countPdfPages(buf: Buffer): number | null {
  const matches = buf.toString("latin1").match(/\/Type\s*\/Page(?![s\w])/g);
  return matches ? matches.length : null;
}
