import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { splitLines } from "@/lib/scan-import/template-match";

export default async function ScanTemplatesPage({ searchParams }: { searchParams: Promise<{ templateApplied?: string }> }) {
  const { templateApplied } = await searchParams;
  const templates = await prisma.scan_voucher_templates.findMany({ orderBy: [{ is_active: "desc" }, { supplier_code: "asc" }, { id: "asc" }] });
  const suppliers = await prisma.suppliers.findMany({
    where: { code: { in: [...new Set(templates.map((t) => t.supplier_code))] } },
    select: { code: true, name1: true },
  });
  const supplierName = new Map(suppliers.map((s) => [s.code, s.name1]));
  const applied = Number(templateApplied ?? "NaN");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-bold text-slate-800">伝票の種類（テンプレート）</h1>
        <div className="flex items-center gap-4 text-sm">
          <Link
            href="/scan-import/templates/new"
            className="rounded bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-700"
          >
            テンプレートを登録
          </Link>
          <Link href="/scan-import" className="text-blue-600 hover:underline">
            スキャン仕入取込へ戻る
          </Link>
        </div>
      </div>
      <p className="text-xs text-slate-500">
        仕入先ごとに、伝票に印字された会社名・電話番号を登録しておくと、読み取ったときに仕入先が自動で決まります。読み取りのメモは、その会社の伝票を読むときの指示に足します。
      </p>
      {!Number.isNaN(applied) && (
        <p className="rounded bg-green-50 px-4 py-3 text-sm text-green-800">
          保存しました。{applied > 0 && `まだ登録していない伝票${applied}枚に、このテンプレートを当てはめました。`}
        </p>
      )}
      {templates.length === 0 ? (
        <p className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">まだテンプレートはありません。</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white p-6">
          <table className="w-full min-w-[800px] text-sm" data-testid="scan-template-list">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="pb-2">名前</th>
                <th className="pb-2">仕入先</th>
                <th className="pb-2">伝票の会社名</th>
                <th className="pb-2">電話・FAX</th>
                <th className="pb-2">読み取りのメモ</th>
                <th className="pb-2"></th>
              </tr>
            </thead>
            <tbody>
              {templates.map((t) => (
                <tr key={t.id} className={`border-t border-slate-100 align-top ${t.is_active ? "" : "text-slate-400"}`}>
                  <td className="py-2">
                    {t.name}
                    {!t.is_active && <span className="ml-1 text-xs">（使わない）</span>}
                  </td>
                  <td className="py-2">
                    <span className="font-mono text-xs">{t.supplier_code}</span> {supplierName.get(t.supplier_code)}
                  </td>
                  <td className="py-2 text-xs">{splitLines(t.match_names).join("、")}</td>
                  <td className="py-2 text-xs">{splitLines(t.match_phones).join("、")}</td>
                  <td className="max-w-xs py-2 text-xs">{t.reading_notes}</td>
                  <td className="py-2 text-right">
                    <Link href={`/scan-import/templates/${t.id}`} className="text-blue-600 hover:underline">
                      変更
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
