import { prisma } from "@/lib/prisma";
import { TemplateForm } from "../TemplateForm";

// 伝票の種類（テンプレート）の新規登録。確認画面の「この伝票の種類を登録」から来た場合は、読み取った内容を最初から入れる
export default async function NewScanTemplatePage({ searchParams }: { searchParams: Promise<{ draft?: string }> }) {
  const { draft: draftId } = await searchParams;
  const [suppliers, draft] = await Promise.all([
    prisma.suppliers.findMany({ where: { is_active: true }, orderBy: { code: "asc" }, select: { code: true, name1: true } }),
    draftId && /^\d+$/.test(draftId)
      ? prisma.scan_purchase_drafts.findUnique({
          where: { id: BigInt(draftId) },
          select: { id: true, supplier_name_read: true, supplier_phone_read: true, supplier_code: true },
        })
      : Promise.resolve(null),
  ]);
  const supplierName = draft?.supplier_code ? suppliers.find((s) => s.code === draft.supplier_code)?.name1 : null;
  // 読み取った電話番号の文字列（「TEL 03-… FAX 03-…」など）から、番号らしい部分だけを1行ずつにする
  const phones = (draft?.supplier_phone_read ?? "").normalize("NFKC").match(/\d[\d\-() ]{8,}\d/g) ?? [];

  return (
    <div>
      <h1 className="mb-2 text-lg font-bold text-slate-800">伝票の種類（テンプレート）の登録</h1>
      <p className="mb-6 text-sm text-slate-600">
        登録すると、次からこの会社の伝票を読み取ったときに仕入先が自動で決まり、読み取りのメモも使われます。
      </p>
      <TemplateForm
        fromDraftId={draft ? draft.id.toString() : undefined}
        suppliers={suppliers}
        defaults={{
          name: (supplierName ?? draft?.supplier_name_read ?? "").slice(0, 54) + (draft ? "の伝票" : ""),
          supplier_code: draft?.supplier_code ?? "",
          match_names: draft?.supplier_name_read ?? "",
          match_phones: phones.map((p) => p.trim()).join("\n"),
          reading_notes: "",
          is_active: true,
        }}
      />
    </div>
  );
}
