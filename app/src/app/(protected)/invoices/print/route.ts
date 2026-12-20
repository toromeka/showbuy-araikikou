import { auth } from "@/auth";
import { pdfResponse } from "@/lib/pdf";
import { invoicePdf } from "@/lib/print/invoice";

// 請求書PDF（プレビュー用）。?target= は請求実績の番号、または「得意先コード@締め日」（請求更新前の仮の請求書）。
// レイアウトは src/lib/print/invoice.ts
export async function GET(req: Request) {
  const session = await auth();
  if (!session?.user) return new Response("Unauthorized", { status: 401 });

  const target = new URL(req.url).searchParams.get("target") ?? "";
  const result = await invoicePdf(target);
  return result ? pdfResponse(result) : new Response("Not Found", { status: 404 });
}
