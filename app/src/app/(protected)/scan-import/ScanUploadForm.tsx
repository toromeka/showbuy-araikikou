"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { uploadScanPdfAction, type ScanUploadResult } from "@/lib/actions/scan-import";

export function ScanUploadForm({ readerMessage }: { readerMessage?: string }) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [result, setResult] = useState<ScanUploadResult | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!formRef.current) return;
    const formData = new FormData(formRef.current);
    startTransition(async () => {
      const r = await uploadScanPdfAction(formData);
      setResult(r);
      if (r.count) {
        formRef.current?.reset();
        router.refresh();
      }
    });
  }

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="rounded-lg border border-slate-200 bg-white p-6">
      <label className="block max-w-md">
        <span className="mb-1 block text-xs font-medium text-slate-600">スキャンした仕入伝票のPDF</span>
        <input type="file" name="file" accept=".pdf,application/pdf" className="block w-full text-sm" />
      </label>
      {readerMessage && <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-xs text-amber-800">{readerMessage}</p>}
      <div className="mt-4">
        <button
          type="submit"
          disabled={isPending}
          className="rounded bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {isPending ? "読み取り中...（1枚あたり数十秒かかることがあります）" : "読み取る"}
        </button>
      </div>
      {result?.message && (
        <p className={`mt-4 rounded px-4 py-3 text-sm ${result.count === 0 ? "bg-amber-50 text-amber-800" : "bg-red-50 text-red-600"}`}>
          {result.message}
        </p>
      )}
      {!!result?.count && (
        <p className="mt-4 rounded bg-green-50 px-4 py-3 text-sm text-green-800">
          {result.count}枚の伝票を読み取りました。下の一覧から1枚ずつ確認して登録してください。
        </p>
      )}
    </form>
  );
}
