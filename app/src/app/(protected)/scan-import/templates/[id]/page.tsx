import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { TemplateForm } from "../TemplateForm";

export default async function EditScanTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const [template, suppliers] = await Promise.all([
    prisma.scan_voucher_templates.findUnique({ where: { id: Number(id) } }),
    prisma.suppliers.findMany({ where: { is_active: true }, orderBy: { code: "asc" }, select: { code: true, name1: true } }),
  ]);
  if (!template) notFound();
  return (
    <div>
      <h1 className="mb-6 text-lg font-bold text-slate-800">伝票の種類（テンプレート）の変更</h1>
      <TemplateForm
        templateId={id}
        suppliers={suppliers}
        defaults={{
          name: template.name,
          supplier_code: template.supplier_code,
          match_names: template.match_names,
          match_phones: template.match_phones,
          reading_notes: template.reading_notes ?? "",
          is_active: template.is_active,
        }}
      />
    </div>
  );
}
