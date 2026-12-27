"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteReceiptScan } from "@/lib/actions/receipt-scan";

// 読み取り中は数秒ごとに画面を読み直し、終わったら結果を表示する
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(t);
  }, [router]);
  return null;
}

export function DeleteScanButton({ id, imported }: { id: string; imported: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        const msg = imported
          ? "この読み取り結果を削除します（取り込んだ入金伝票は削除されません）。よろしいですか？"
          : "この読み取り結果を削除します。よろしいですか？";
        if (!confirm(msg)) return;
        startTransition(async () => {
          await deleteReceiptScan(id);
          router.push("/receipt-scan");
        });
      }}
      className="rounded border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-60"
    >
      {pending ? "削除中..." : "削除"}
    </button>
  );
}
