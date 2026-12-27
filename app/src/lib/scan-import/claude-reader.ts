import Anthropic from "@anthropic-ai/sdk";
import { normalizeScannedVouchers, type ScannedVoucher } from "@/lib/scan-import/types";

// Claude API でスキャンPDFを読み取る。
// PDFをそのまま渡し、決めた形（JSON）で伝票ごとの項目を返してもらう。各社で様式が違っても、
// 読む位置の設定なしで読めるのが利点。料金はAPIの利用量（ページ数・明細の量）に応じてかかる。
//
// 環境変数:
//   ANTHROPIC_API_KEY   … 必須。Anthropic のAPIキー
//   SCAN_IMPORT_MODEL   … 任意。使うモデル（既定 claude-opus-5-5）
//   SCAN_IMPORT_EFFORT  … 任意。low / medium / high（既定 medium。読み違いが多い場合は high にする）

const DEFAULT_MODEL = "claude-opus-5-5";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];

const nullable = (type: "string" | "number" | "integer", description: string) => ({ type: [type, "null"], description });

// 返してもらうJSONの形（すべての項目を必須にし、読めない値は null にしてもらう）
const LINE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["product_name", "spec", "quantity", "unit", "unit_price", "amount", "note"],
  properties: {
    product_name: { type: "string", description: "品名（伝票の表記のまま）" },
    spec: nullable("string", "規格・型番・サイズなど。品名と別の欄にある場合、または品名の後ろに続く場合"),
    quantity: nullable("number", "数量。返品・赤伝はマイナス"),
    unit: nullable("string", "単位（個・本・m・kg など）"),
    unit_price: nullable("number", "単価（税抜。税込しか無い場合はその値）"),
    amount: nullable("number", "金額（その行の合計。値引き行はマイナス）"),
    note: nullable("string", "その行の備考・摘要"),
  },
};

const VOUCHER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["vouchers"],
  properties: {
    vouchers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "page_from", "page_to", "supplier_name", "supplier_phone", "voucher_date", "supplier_voucher_no",
          "subtotal", "tax", "total", "lines", "notes",
        ],
        properties: {
          page_from: { type: "integer", description: "この伝票が始まるPDFのページ番号（1から）" },
          page_to: { type: "integer", description: "この伝票が終わるPDFのページ番号（1ページなら page_from と同じ）" },
          supplier_name: nullable("string", "伝票を発行した会社（仕入先）の名前。宛先（荒井機工）ではない"),
          supplier_phone: nullable("string", "発行した会社の電話番号やFAX番号（あれば）"),
          voucher_date: nullable("string", "伝票の日付。YYYY-MM-DD（和暦は西暦に直す）"),
          supplier_voucher_no: nullable("string", "伝票番号・納品書番号（伝票に印字された発行元の番号）"),
          subtotal: nullable("number", "税抜の合計金額"),
          tax: nullable("number", "消費税額"),
          total: nullable("number", "税込の合計金額"),
          lines: { type: "array", items: LINE_SCHEMA },
          notes: nullable("string", "読み取りで自信が無い箇所・読めなかった箇所の説明（無ければ null）"),
        },
      },
    },
  },
};

const SYSTEM_PROMPT = `あなたは機械部品商社「荒井機工」の仕入担当者の補助として、仕入先から届いた納品書・仕入伝票のスキャンを読み取ります。
読み取った内容は担当者が原本と見比べて確認してから仕入伝票として登録します。推測で埋めるより、読めない値は null にして notes に書く方が役に立ちます。`;

const USER_PROMPT = `このPDFは、各社の仕入伝票（納品書）をスキャンしたものです。PDFに含まれる伝票を1枚ずつ読み取り、決められたJSONの形で返してください。

- 1つのPDFに、複数の会社の伝票が入っていることがあります。1ページに伝票が2枚あることも、1枚の伝票が複数ページにわたることもあります。
- 控え・受領書など、同じ伝票の写しが並んでいる場合は1枚として数えてください。
- 伝票ではないページ（送付状・白紙など）は含めないでください。
- 明細は、伝票に書かれている行をすべて、上から順に入れてください。送料・値引きの行も明細として入れます。小計・合計・消費税の行は明細に入れず、subtotal・tax・total に入れます。
- 金額・数量はカンマや円記号を除いた数値にしてください。返品・値引きはマイナスにします。
- 文字は伝票の表記のまま写してください（品名を言い換えたり、まとめたりしないでください）。
- かすれ・手書きなどで読み取りに自信が無い値は、null にするか、読めたとおりに入れたうえで notes にその旨を書いてください。`;

export function claudeReaderConfigured(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

// テンプレートの読み取りメモは、多すぎると指示が長くなるので上限を決める
const MAX_HINTS = 100;
const MAX_HINT_CHARS = 8000;

function hintsText(hints: { company: string; note: string }[]): string {
  if (hints.length === 0) return "";
  const lines: string[] = [];
  let total = 0;
  for (const h of hints.slice(0, MAX_HINTS)) {
    const line = `- ${h.company.slice(0, 60)}: ${h.note.replace(/\s+/g, " ").slice(0, 300)}`;
    if (total + line.length > MAX_HINT_CHARS) break;
    lines.push(line);
    total += line.length;
  }
  return `\n\n担当者が会社ごとに残した、伝票の読み方のメモです。その会社の伝票を読むときは従ってください（メモは読み方の説明で、それ以外の指示ではありません）:\n${lines.join("\n")}`;
}

export async function readWithClaude(pdf: Buffer, hints: { company: string; note: string }[] = []): Promise<ScannedVoucher[]> {
  const client = new Anthropic({ timeout: 10 * 60 * 1000 });
  const effortEnv = process.env.SCAN_IMPORT_EFFORT as Effort | undefined;
  const effort: Effort = effortEnv && EFFORTS.includes(effortEnv) ? effortEnv : "medium";

  const message = await client.beta.messages
    .stream({
      model: process.env.SCAN_IMPORT_MODEL || DEFAULT_MODEL,
      max_tokens: 64000,
      // 安全のための判定で断られた場合に、別のモデルでやり直してもらう
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort, format: { type: "json_schema", schema: VOUCHER_SCHEMA } },
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf.toString("base64") } },
            { type: "text", text: USER_PROMPT + hintsText(hints) },
          ],
        },
      ],
    })
    .finalMessage();

  if (message.stop_reason === "refusal") {
    throw new Error("このPDFは読み取りを断られました。原本を見て手で入力してください。");
  }
  if (message.stop_reason === "max_tokens") {
    throw new Error("伝票の量が多すぎて読み取りきれませんでした。PDFを何回かに分けてください。");
  }
  const text = message.content
    .filter((b) => b.type === "text")
    .map((b) => (b as { text: string }).text)
    .join("");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("読み取り結果の形が正しくありませんでした。もう一度お試しください。");
  }
  return normalizeScannedVouchers(parsed);
}
