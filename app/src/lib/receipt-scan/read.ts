import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { prisma } from "@/lib/prisma";
import { ScanResultSchema, type ScanResult } from "@/lib/receipt-scan/schema";

// 入金チェックリスト（旧システムの印刷物）のスキャンPDF・スクショを、Claude に読ませて入金伝票の形にする。
// APIキーは環境変数 ANTHROPIC_API_KEY（Railway の Variables に設定する）。

// 読み取りに使うモデル。読み違いは最後のページの合計との検算で見つけられるが、手で直す手間を減らすため、上位のモデルを使う
export const SCAN_MODEL = "claude-opus-5-6";

// 1回に送れる量（APIの上限は1リクエスト32MB・PDF600ページ。base64にすると約1.37倍になるため余裕を見る）
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const MAX_FILES = 30;
export const ACCEPTED_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;
type AcceptedType = (typeof ACCEPTED_TYPES)[number];

export function isScanConfigured(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

const SYSTEM = `あなたは、販売管理システムの旧システムが印刷した「入金チェックリスト」を読み取り、入金伝票のデータに書き写す係です。
書類は、スキャンしたPDFか、画面のスクリーンショットです。ページが90度回転していることがあります。

書類の形:
- 伝票ごとに「伝票番号:006646 伝票日付:2026/09/24 得意先:0079:西村」のような見出しの行があり、その下に明細の行（No・区分・入金金額・備考・手形決済日・手形No）が続きます。
- 区分は 現金・振込・手形・手数料・相殺・その他 のどれかです。
- 明細が2行以上の伝票には「伝票計」の行があります。伝票計は明細ではないので lines に入れず、printed_total に入れてください。
- 伝票の見出しがページの最後にあり、明細が次のページに続くことがあります。同じ伝票として1つにまとめてください。
- 最後のページの終わりに「現金計・振込計・手数料計・手形計・相殺計・その他計・入金合計」があります。totals に入れてください。

書き写し方:
- 印字されている文字をそのまま書き写してください。推測で補ったり、計算して直したりしないでください。金額はカンマを除いた整数です。
- 伝票番号・得意先コードは、先頭の0も含めて印字どおりの数字にしてください。
- 日付は YYYY-MM-DD にしてください。備考は印字どおりの文字（例: 9/25）にしてください。
- すべてのページのすべての伝票を、伝票番号の順に書き出してください。1件も飛ばさないでください。
- かすれていて読めない所や自信のない所は、一番近いと思う値を書いたうえで、notes にどの伝票のどこかを日本語で書いてください。`;

type ScanFile = { name: string; media_type: string; data: Buffer };

function contentBlocks(files: ScanFile[]): Anthropic.Beta.BetaContentBlockParam[] {
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = files.map((f) =>
    f.media_type === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: f.data.toString("base64") }, title: f.name }
      : {
          type: "image",
          source: { type: "base64", media_type: f.media_type as Exclude<AcceptedType, "application/pdf">, data: f.data.toString("base64") },
        },
  );
  blocks.push({
    type: "text",
    text:
      files.length > 1
        ? `この${files.length}つのファイルは、同じ入金チェックリストのページです（選ばれた順）。すべての伝票を書き写してください。`
        : "この入金チェックリストのすべての伝票を書き写してください。",
  });
  return blocks;
}

// 読み取りを実行して、結果を receipt_scans に保存する（画面の応答のあとに after() から呼ぶ）
export async function runReceiptScan(scanId: bigint): Promise<void> {
  try {
    const files = await prisma.receipt_scan_files.findMany({ where: { scan_id: scanId }, orderBy: { seq: "asc" } });
    const { result, usage } = await readReceiptChecklist(
      files.map((f) => ({ name: f.name, media_type: f.media_type, data: Buffer.from(f.data) })),
    );
    await prisma.receipt_scans.update({
      where: { id: scanId },
      data: { status: "done", result, usage, finished_at: new Date() },
    });
  } catch (e) {
    await prisma.receipt_scans
      .update({ where: { id: scanId }, data: { status: "error", error: scanErrorMessage(e), finished_at: new Date() } })
      .catch(() => {});
  }
}

async function readReceiptChecklist(files: ScanFile[]): Promise<{ result: ScanResult; usage: object }> {
  const client = new Anthropic();
  const stream = client.beta.messages.stream({
    model: SCAN_MODEL,
    max_tokens: 64000,
    thinking: { type: "adaptive" },
    // 数字を1つも読み違えないことが大事なので、深めに考えさせる
    output_config: { effort: "high", format: betaZodOutputFormat(ScanResultSchema) },
    // 安全のための判定で断られたときは、別のモデルで読み直す
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM,
    messages: [{ role: "user", content: contentBlocks(files) }],
  });
  const message = await stream.finalMessage();

  if (message.stop_reason === "refusal") throw new ScanError("AIが読み取りを断りました。書類の内容を確認してください。");
  if (message.stop_reason === "max_tokens") throw new ScanError("書類が長すぎて、最後まで読み取れませんでした。ページを分けて読み取ってください。");
  if (message.stop_reason !== "end_turn" || !message.parsed_output) {
    throw new ScanError(`読み取った内容を受け取れませんでした（${message.stop_reason}）。もう一度お試しください。`);
  }
  return { result: message.parsed_output, usage: { model: message.model, ...message.usage } };
}

class ScanError extends Error {}

function scanErrorMessage(e: unknown): string {
  if (e instanceof ScanError) return e.message;
  if (e instanceof Anthropic.AuthenticationError) return "AnthropicのAPIキーが正しくありません（Railway の ANTHROPIC_API_KEY を確認してください）。";
  if (e instanceof Anthropic.PermissionDeniedError) return "AnthropicのAPIキーに、このモデルを使う権限がありません。";
  if (e instanceof Anthropic.RateLimitError) return "AIの利用が混み合っているか、利用上限に達しました。しばらくしてからもう一度お試しください。";
  if (e instanceof Anthropic.BadRequestError) return `AIに送った内容に問題がありました: ${e.message}`;
  if (e instanceof Anthropic.APIError) return `AIの呼び出しに失敗しました（${e.status ?? "接続エラー"}）。しばらくしてからもう一度お試しください。`;
  return `読み取りに失敗しました: ${e instanceof Error ? e.message : String(e)}`;
}
