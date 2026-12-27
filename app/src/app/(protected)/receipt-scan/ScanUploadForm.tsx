"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { startReceiptScan } from "@/lib/actions/receipt-scan";

const ACCEPT = "application/pdf,image/png,image/jpeg,image/webp";

// 読み取るファイルを選ぶ。スクショは Ctrl+V で貼り付けることもできる（何枚でも。貼り付けた順にページとして読む）
export function ScanUploadForm() {
  const router = useRouter();
  const [files, setFiles] = useState<File[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const pasted = [...(e.clipboardData?.files ?? [])].filter((f) => ACCEPT.split(",").includes(f.type));
      if (pasted.length === 0) return;
      e.preventDefault();
      const stamp = new Date().toLocaleTimeString("ja-JP").replaceAll(":", "");
      setFiles((cur) => [
        ...cur,
        ...pasted.map((f, i) => new File([f], `貼り付け${stamp}_${cur.length + i + 1}.${f.type.split("/")[1]}`, { type: f.type })),
      ]);
      setMessage(null);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  function addFiles(list: FileList | null) {
    if (!list) return;
    setFiles((cur) => [...cur, ...list]);
    setMessage(null);
  }

  function submit() {
    if (files.length === 0) return setMessage("ファイルを選ぶか、スクショを貼り付けてください。");
    const fd = new FormData();
    for (const f of files) fd.append("files", f);
    startTransition(async () => {
      const res = await startReceiptScan(fd);
      if (res.id) router.push(`/receipt-scan/${res.id}`);
      else setMessage(res.message ?? "読み取りを始められませんでした。");
    });
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <span className="mb-1 block text-xs font-medium text-slate-600">入金チェックリストのPDF・画像（複数選べます）</span>
      <label className="inline-block cursor-pointer rounded border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
        ファイルを選ぶ
        <input
          type="file"
          multiple
          accept={ACCEPT}
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
          className="sr-only"
        />
      </label>
      <p className="mt-1 text-xs text-slate-500">
        画面のスクショは、この画面で Ctrl+V を押すと貼り付けられます。複数のファイルは、並んでいる順に1つのリストとして読み取ります。
      </p>

      {files.length > 0 && (
        <ol className="mt-3 space-y-1 text-sm" aria-label="読み取るファイル">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-2">
              <span className="w-6 text-right text-slate-400">{i + 1}.</span>
              <span className="truncate">{f.name}</span>
              <span className="text-xs text-slate-400">{Math.ceil(f.size / 1024).toLocaleString()}KB</span>
              <button
                type="button"
                onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}
                className="text-xs text-red-600 hover:underline"
              >
                外す
              </button>
            </li>
          ))}
        </ol>
      )}

      <div className="mt-4 flex items-center gap-3">
        <button
          type="button"
          onClick={submit}
          disabled={pending || files.length === 0}
          className="rounded bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {pending ? "送信中..." : "読み取りを始める"}
        </button>
        {message && <p className="text-sm text-red-600">{message}</p>}
      </div>
    </section>
  );
}
