"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { uploadScanPdfAction } from "@/lib/actions/scan-import";

// スキャンした仕入伝票のPDFを選んで読み取る。
// 「PDFファイルを選択」ボタン（複数選択可）か、この枠へのドラッグ＆ドロップで何ファイルでも選べ、
// 「読み取る」で1ファイルずつ順に読み取る（1ファイルの失敗で残りを止めない）。

const MAX_PDF_BYTES = 20 * 1024 * 1024; // サーバー側（src/lib/actions/scan-import.ts）と同じ上限

type Item = {
  key: string;
  file: File;
  status: "waiting" | "reading" | "done" | "error";
  message?: string;
};

const isPdfFile = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;

export function ScanUploadForm({ readerMessage }: { readerMessage?: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [rejected, setRejected] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  function addFiles(list: FileList | File[]) {
    const ng: string[] = [];
    const ok: Item[] = [];
    for (const f of Array.from(list)) {
      if (!isPdfFile(f)) ng.push(`${f.name}（PDFではありません）`);
      else if (f.size > MAX_PDF_BYTES) ng.push(`${f.name}（20MBを超えています。何回かに分けてスキャンしてください）`);
      else ok.push({ key: `${f.name}-${f.size}-${f.lastModified}-${Math.random().toString(36).slice(2)}`, file: f, status: "waiting" });
    }
    setRejected(ng);
    // 前回読み取りが終わったものは一覧から外し、新しく選んだものを後ろに足す
    setItems((prev) => [...prev.filter((i) => i.status === "waiting"), ...ok]);
  }

  function update(key: string, patch: Partial<Item>) {
    setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  }

  async function readAll() {
    const targets = items.filter((i) => i.status === "waiting");
    if (targets.length === 0) return;
    setItems(targets);
    setRejected([]);
    setRunning(true);
    let anyRead = false;
    for (const item of targets) {
      update(item.key, { status: "reading" });
      try {
        const fd = new FormData();
        fd.append("file", item.file);
        const r = await uploadScanPdfAction(fd);
        if (r.count) {
          anyRead = true;
          update(item.key, { status: "done", message: `${r.count}枚の伝票を読み取りました` });
        } else {
          update(item.key, { status: "error", message: r.message ?? "読み取れませんでした" });
        }
      } catch (e) {
        update(item.key, { status: "error", message: `読み取りに失敗しました: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
    setRunning(false);
    if (anyRead) router.refresh();
  }

  const waiting = items.filter((i) => i.status === "waiting").length;
  const finished = items.filter((i) => i.status === "done" || i.status === "error").length;

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!running) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!running && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center gap-3 rounded-lg border-2 border-dashed px-6 py-8 text-center ${
          dragOver ? "border-blue-400 bg-blue-50" : "border-slate-300 bg-slate-50"
        }`}
        data-testid="scan-drop-zone"
      >
        <input
          ref={inputRef}
          type="file"
          name="file"
          multiple
          accept=".pdf,application/pdf"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) addFiles(e.target.files);
            e.target.value = ""; // 同じファイルをもう一度選べるようにする
          }}
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={running}
          className="rounded bg-white px-5 py-2 text-sm font-semibold text-blue-700 shadow-sm ring-1 ring-blue-300 hover:bg-blue-50 disabled:opacity-60"
        >
          PDFファイルを選択（複数選べます）
        </button>
        <p className="text-xs text-slate-500">
          ここにPDFをドラッグして入れることもできます。ファイルを選ぶ画面では、Ctrlキー（MacはCommandキー）やShiftキーを押しながらクリックすると、複数のファイルを選べます。
        </p>
      </div>

      {readerMessage && <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-xs text-amber-800">{readerMessage}</p>}

      {rejected.length > 0 && (
        <ul className="mt-3 list-disc rounded bg-red-50 py-2 pl-8 pr-3 text-xs text-red-700">
          {rejected.map((r, i) => (
            <li key={i}>選べないファイル: {r}</li>
          ))}
        </ul>
      )}

      {items.length > 0 && (
        <ul className="mt-4 divide-y divide-slate-100 rounded border border-slate-200 text-sm" data-testid="scan-file-list">
          {items.map((i) => (
            <li key={i.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <span className="min-w-0 flex-1 truncate">{i.file.name}</span>
              <span className="text-xs text-slate-400">{sizeText(i.file.size)}</span>
              <span
                className={`text-xs ${
                  i.status === "done"
                    ? "text-green-700"
                    : i.status === "error"
                      ? "text-red-600"
                      : i.status === "reading"
                        ? "font-semibold text-blue-700"
                        : "text-slate-500"
                }`}
              >
                {i.status === "waiting" && "読み取り待ち"}
                {i.status === "reading" && "読み取り中…（1枚あたり数十秒かかることがあります）"}
                {(i.status === "done" || i.status === "error") && i.message}
              </span>
              {i.status === "waiting" && !running && (
                <button
                  type="button"
                  onClick={() => setItems((prev) => prev.filter((x) => x.key !== i.key))}
                  className="text-xs text-slate-400 hover:text-red-600"
                  aria-label={`${i.file.name}を外す`}
                >
                  外す
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={readAll}
          disabled={running || waiting === 0}
          className="rounded bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {running
            ? `読み取り中…（${finished + 1}／${items.length}ファイル目）`
            : waiting > 0
              ? `読み取る（${waiting}ファイル）`
              : "読み取る"}
        </button>
        {!running && finished > 0 && waiting === 0 && (
          <p className="text-sm text-slate-600">読み取りが終わりました。下の一覧から1枚ずつ確認して登録してください。</p>
        )}
      </div>
    </section>
  );
}
