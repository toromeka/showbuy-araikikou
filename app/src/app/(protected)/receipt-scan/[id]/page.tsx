import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import type { ScanResult } from "@/lib/receipt-scan/schema";
import { SCAN_STATUS_LABELS, scanStatus } from "@/lib/receipt-scan/status";
import { AutoRefresh, DeleteScanButton } from "./ScanControls";
import { ScanReview } from "./ScanReview";

// AIの利用料の目安（Claude Opus 5.6: 入力 $4・出力 $20 / 100万トークン。1ドル150円で計算）
function costYen(usage: unknown): number | null {
  const u = usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | null;
  if (!u || typeof u.input_tokens !== "number" || typeof u.output_tokens !== "number") return null;
  const input = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  return Math.round(((input * 4 + u.output_tokens * 20) / 1_000_000) * 150);
}

export default async function ReceiptScanDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const scan = await prisma.receipt_scans.findUnique({
    where: { id: BigInt(id) },
    select: {
      id: true,
      status: true,
      error: true,
      result: true,
      usage: true,
      created_at: true,
      imported_at: true,
      receipt_scan_files: { select: { seq: true, name: true, media_type: true }, orderBy: { seq: "asc" } },
    },
  });
  if (!scan) notFound();
  const status = scanStatus(scan);
  const result = scan.result as ScanResult | null;

  // 確認の画面で、得意先コードの横にマスタの得意先名を出す
  const customers =
    result && (status === "done" || status === "imported")
      ? await prisma.customers.findMany({
          where: { code: { in: [...new Set(result.vouchers.map((v) => v.customer_code.trim().padStart(4, "0")))] } },
          select: { code: true, name1: true, short_name: true },
        })
      : [];
  const yen = costYen(scan.usage);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-800">入金チェックリストの読み取り</h1>
          <p className="text-sm text-slate-600">
            状態: <span className="font-semibold">{SCAN_STATUS_LABELS[status] ?? status}</span>
            {yen !== null && <span className="ml-3 text-xs text-slate-500">AIの利用料の目安: 約{yen.toLocaleString()}円</span>}
          </p>
        </div>
        <div className="flex gap-2">
          {status !== "reading" && <DeleteScanButton id={id} imported={status === "imported"} />}
          <Link
            href="/receipt-scan"
            className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50"
          >
            一覧に戻る
          </Link>
        </div>
      </div>

      <section className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
        <span className="mr-2 text-xs text-slate-500">元の書類:</span>
        {scan.receipt_scan_files.map((f) => (
          <a
            key={f.seq}
            href={`/receipt-scan/${id}/files/${f.seq}`}
            target="_blank"
            rel="noopener noreferrer"
            className="mr-4 text-blue-600 hover:underline"
          >
            {f.seq}. {f.name}
          </a>
        ))}
      </section>

      {status === "reading" && (
        <section className="rounded-lg border border-blue-200 bg-blue-50 p-6 text-sm text-blue-900">
          <p className="font-semibold">AIが読み取っています。数分かかります。</p>
          <p className="mt-1">この画面は自動で更新されます。ほかの画面に移っても、読み取りは続きます。</p>
          <AutoRefresh />
        </section>
      )}

      {status === "stuck" && (
        <p className="rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          読み取りが途中で止まりました（読み取り中にシステムが再起動した可能性があります）。この読み取りを削除して、もう一度読み取ってください。
        </p>
      )}

      {status === "error" && (
        <p className="rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{scan.error ?? "読み取りに失敗しました。"}</p>
      )}

      {result && (status === "done" || status === "imported") && (
        <ScanReview
          scanId={id}
          initial={result}
          imported={status === "imported"}
          customers={customers.map((c) => ({ code: c.code, name: c.short_name ? `${c.name1}（${c.short_name}）` : c.name1 }))}
        />
      )}
    </div>
  );
}
