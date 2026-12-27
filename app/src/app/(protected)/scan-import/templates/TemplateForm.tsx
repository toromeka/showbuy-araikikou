"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveTemplateAction, type TemplateInput } from "@/lib/actions/scan-import";

type SupplierOption = { code: string; name1: string };

export function TemplateForm({
  templateId,
  fromDraftId,
  suppliers,
  defaults,
}: {
  templateId?: string;
  fromDraftId?: string;
  suppliers: SupplierOption[];
  defaults: TemplateInput;
}) {
  const router = useRouter();
  const [form, setForm] = useState<TemplateInput>(defaults);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const selected = suppliers.find((s) => s.code === form.supplier_code.trim());
  const set = (patch: Partial<TemplateInput>) => setForm((f) => ({ ...f, ...patch }));

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const r = await saveTemplateAction(templateId ?? null, form, fromDraftId ?? null);
      if (r.error) {
        setError(r.error);
        return;
      }
      const back = fromDraftId ? `/scan-import/${fromDraftId}` : "/scan-import/templates";
      router.push(`${back}?templateApplied=${r.applied ?? 0}`);
      router.refresh();
    });
  }

  return (
    <form onSubmit={handleSubmit} className="max-w-3xl space-y-4 rounded-lg border border-slate-200 bg-white p-6">
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-slate-600">テンプレートの名前</span>
        <input
          value={form.name}
          onChange={(e) => set({ name: e.target.value })}
          maxLength={60}
          placeholder="例: テスト鋼材の納品書"
          className="input"
          name="name"
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-slate-600">仕入先（コードを入力するか、候補から選んでください）</span>
        <input
          value={form.supplier_code}
          onChange={(e) => set({ supplier_code: e.target.value.split(" ")[0] })}
          list="scan-template-suppliers"
          className="input max-w-xs"
          name="supplier_code"
        />
        <datalist id="scan-template-suppliers">
          {suppliers.map((s) => (
            <option key={s.code} value={s.code}>
              {s.name1}
            </option>
          ))}
        </datalist>
        <span className="mt-1 block text-xs text-slate-500">
          {form.supplier_code.trim() ? (selected ? selected.name1 : "該当する仕入先が見つかりません") : ""}
        </span>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">伝票に印字された会社名（1行に1つ。複数書けます）</span>
          <textarea
            value={form.match_names}
            onChange={(e) => set({ match_names: e.target.value })}
            rows={3}
            className="input"
            name="match_names"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">伝票に印字された電話・FAX番号（1行に1つ）</span>
          <textarea
            value={form.match_phones}
            onChange={(e) => set({ match_phones: e.target.value })}
            rows={3}
            className="input"
            name="match_phones"
          />
        </label>
      </div>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-slate-600">読み取りのメモ（任意）</span>
        <textarea
          value={form.reading_notes}
          onChange={(e) => set({ reading_notes: e.target.value })}
          rows={3}
          placeholder="例: 品番は規格の欄に書かれている。金額は税込で書かれている。"
          className="input"
          name="reading_notes"
        />
        <span className="mt-1 block text-xs text-slate-500">この会社の伝票を読み取るとき、このメモを読み取りの指示に足します。</span>
      </label>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={form.is_active} onChange={(e) => set({ is_active: e.target.checked })} />
        使う（外すと、このテンプレートは判定に使いません）
      </label>

      {error && <p className="rounded bg-red-50 px-4 py-3 text-sm text-red-600">{error}</p>}
      <div className="flex gap-3">
        <button
          type="submit"
          disabled={isPending}
          className="rounded bg-blue-600 px-6 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {isPending ? "保存中..." : "保存"}
        </button>
        <a
          href={fromDraftId ? `/scan-import/${fromDraftId}` : "/scan-import/templates"}
          className="rounded px-6 py-2 text-sm text-slate-500 hover:bg-slate-100"
        >
          キャンセル
        </a>
      </div>
    </form>
  );
}
