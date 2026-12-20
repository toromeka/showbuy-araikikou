import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";

// 取り込んだスキャンPDFの原本（確認画面で、読み取り結果と見比べるために表示する）
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  if (!/^\d+$/.test(id)) return new Response("Not Found", { status: 404 });
  const file = await prisma.scan_import_files.findUnique({ where: { id: BigInt(id) }, select: { pdf: true } });
  if (!file) return new Response("Not Found", { status: 404 });
  return new Response(new Uint8Array(file.pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="scan-${id}.pdf"`,
      "Cache-Control": "private, max-age=3600",
    },
  });
}
