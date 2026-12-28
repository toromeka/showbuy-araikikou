import Link from "next/link";
import { PrintButtons } from "@/components/PrintButtons";

// 伝票を新規に保存した後、続けて次の伝票を入力する画面の上に出す「保存しました」のお知らせ。
// 保存した伝票を開くリンクと、売上伝票なら納品書のプレビュー・印刷（保存と同時に印刷した場合はその状況）を出す。
export function SavedVoucherNotice({
  label,
  voucherNo,
  partner,
  amount,
  href,
  print,
}: {
  label: string;
  voucherNo: string;
  partner: string;
  amount: number;
  href: string;
  print?: {
    docType: "delivery_note";
    targetId: string;
    previewHref: string;
    initialJob: { jobId: string; cassette: number } | null;
    initialError: string | null;
  };
}) {
  return (
    <div
      className="mb-6 flex flex-wrap items-start justify-between gap-3 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800"
      data-testid="saved-notice"
    >
      <div>
        <p className="font-semibold">
          {label} {voucherNo}（{partner}・{amount.toLocaleString()}円）を保存しました。
        </p>
        <p className="mt-0.5 text-xs text-green-700">
          続けて次の伝票を入力できます。{" "}
          <Link href={href} className="font-semibold underline">
            保存した伝票を開く
          </Link>
        </p>
      </div>
      {print && <PrintButtons {...print} compact />}
    </div>
  );
}

// 新規登録画面のURLの後ろ（?saved=…&date=…&print_job=…）を読む
export type NewVoucherSearchParams = { saved?: string; date?: string; print_job?: string; cassette?: string; print_error?: string };

export function readSavedParams(sp: NewVoucherSearchParams) {
  return {
    savedId: sp.saved && /^\d+$/.test(sp.saved) ? sp.saved : null,
    // 続けて入力するときは、伝票日付を前の伝票と同じにする
    date: sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : undefined,
    initialJob: sp.print_job && /^\d+$/.test(sp.print_job) ? { jobId: sp.print_job, cassette: Number(sp.cassette) || 0 } : null,
    initialError: sp.print_error ?? null,
  };
}
