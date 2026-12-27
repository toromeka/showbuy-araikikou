import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";

// 読み取りに使った元の書類（確認の画面で見比べるため、ブラウザの中で開く）
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; seq: string }> }) {
  const session = await auth();
  if (!session?.user) return new Response("Unauthorized", { status: 401 });

  const { id, seq } = await params;
  if (!/^\d+$/.test(id) || !/^\d+$/.test(seq)) return new Response("Not Found", { status: 404 });
  const file = await prisma.receipt_scan_files.findUnique({ where: { scan_id_seq: { scan_id: BigInt(id), seq: Number(seq) } } });
  if (!file) return new Response("Not Found", { status: 404 });
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.media_type,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    },
  });
}
