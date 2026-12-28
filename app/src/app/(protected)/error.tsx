"use client";

import { useEffect } from "react";

// 画面でエラーが起きたときの表示（既定の英語の表示の代わり）。
// よくある原因は、使っている途中にシステムが更新されたこと（画面が古いままになり、保存や検索がサーバーと合わなくなる）。
// 伝票の入力途中の内容はブラウザに自動保存しているので、読み込み直した後に「戻す」で戻せる。
export default function ProtectedError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const updated = /Server Action|deployment|Failed to fetch|ChunkLoadError|Loading chunk/i.test(`${error.name} ${error.message}`);

  return (
    <div className="max-w-2xl rounded-lg border border-amber-300 bg-amber-50 p-6 text-sm text-slate-700">
      <h1 className="mb-2 text-base font-bold text-amber-800">
        {updated ? "システムが更新されたため、画面を読み込み直してください" : "エラーが起きました"}
      </h1>
      <p className="mb-2">
        {updated
          ? "この画面を開いている間に、システムが新しい版に更新されました。お手数ですが「読み込み直す」を押してください。"
          : "一時的な通信の不具合などでエラーが起きました。「読み込み直す」を押してください。続く場合はお知らせください。"}
      </p>
      <p className="mb-4 rounded bg-white px-3 py-2 text-xs text-slate-600">
        伝票・見積書の入力途中の内容は、このパソコンに自動で保存しています。読み込み直した後、画面の上に出る「戻す」を押すと元に戻せます。
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700"
        >
          読み込み直す
        </button>
        {!updated && (
          <button type="button" onClick={() => retry()} className="rounded border border-slate-300 bg-white px-5 py-2 text-sm text-slate-600 hover:bg-slate-50">
            もう一度試す
          </button>
        )}
      </div>
      {error.digest && <p className="mt-3 text-[11px] text-slate-400">エラー番号: {error.digest}</p>}
    </div>
  );
}
