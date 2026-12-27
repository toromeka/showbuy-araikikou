import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { isScanConfigured } from "@/lib/receipt-scan/read";
import { SCAN_STATUS_LABELS, scanStatus } from "@/lib/receipt-scan/status";
import type { ScanResult } from "@/lib/receipt-scan/schema";
import { ScanUploadForm } from "./ScanUploadForm";

const when = (d: Date) =>
  new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" }).format(d);

// 入金チェックリストの読み取り。旧システムで印刷した入金チェックリストのスキャン（PDF）や画面のスクショを、
// AIで読み取って入金伝票にする
export default async function ReceiptScanPage() {
  const scans = await prisma.receipt_scans.findMany({
    orderBy: { id: "desc" },
    take: 20,
    select: {
      id: true,
      status: true,
      created_at: true,
      result: true,
      users: { select: { display_name: true } },
      receipt_scan_files: { select: { name: true }, orderBy: { seq: "asc" } },
    },
  });
  const configured = isScanConfigured();

  return (
    <div className="max-w-5xl space-y-6">
      <div>
        <h1 className="mb-1 text-lg font-bold text-slate-800">入金チェックリストの読み取り</h1>
        <div className="space-y-1 text-sm text-slate-600">
          <p>
            旧システムで印刷した「入金チェックリスト」のスキャン（PDF）や、画面のスクリーンショットをAIで読み取り、入金伝票として取り込みます。
          </p>
          <ul className="list-disc pl-5 text-xs text-slate-500">
            <li>読み取りには数分かかります。読み取りが終わると、元の書類と見比べて直せる確認の画面になります。</li>
            <li>
              最後のページの「現金計・振込計…入金合計」と読み取った金額の合計を比べて、読み違いが無いか確かめます。合わない所を直してから取り込んでください。
            </li>
            <li>取り込みは日計伝票取込と同じ仕組みです。登録済みの伝票番号は取り込まれず、二重には登録されません。</li>
            <li>AI（Anthropic社のClaude）の利用料がかかります（10ページほどのリストで1回あたり100円前後の見込み）。</li>
          </ul>
        </div>
      </div>

      {configured ? (
        <ScanUploadForm />
      ) : (
        <p className="rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          AIのAPIキーが設定されていないため、まだ読み取りできません。Anthropic社のAPIキーを、Railway の Variables に
          <code className="mx-1 rounded bg-white px-1">ANTHROPIC_API_KEY</code>
          という名前で設定してください。
        </p>
      )}

      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="mb-3 text-sm font-bold text-slate-600">最近の読み取り</h2>
        {scans.length === 0 ? (
          <p className="text-sm text-slate-500">まだ読み取りはありません。</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
              <tr>
                <th className="pb-2 pr-4">日時</th>
                <th className="pb-2 pr-4">ファイル</th>
                <th className="pb-2 pr-4 text-right">伝票</th>
                <th className="pb-2 pr-4">状態</th>
                <th className="pb-2 pr-4">実行者</th>
              </tr>
            </thead>
            <tbody>
              {scans.map((s) => {
                const st = scanStatus(s);
                const count = (s.result as ScanResult | null)?.vouchers?.length;
                return (
                  <tr key={s.id.toString()} className="border-b border-slate-50">
                    <td className="py-2 pr-4">
                      <Link href={`/receipt-scan/${s.id}`} className="text-blue-600 hover:underline">
                        {when(s.created_at)}
                      </Link>
                    </td>
                    <td className="max-w-xs truncate py-2 pr-4 text-slate-600">{s.receipt_scan_files.map((f) => f.name).join("、")}</td>
                    <td className="py-2 pr-4 text-right">{count !== undefined ? `${count}件` : "-"}</td>
                    <td className={`py-2 pr-4 ${st === "error" || st === "stuck" ? "text-red-600" : st === "done" ? "font-semibold text-amber-700" : "text-slate-600"}`}>
                      {SCAN_STATUS_LABELS[st] ?? st}
                    </td>
                    <td className="py-2 text-slate-500">{s.users?.display_name ?? "-"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
