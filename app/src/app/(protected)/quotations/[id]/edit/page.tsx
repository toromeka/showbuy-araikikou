import { notFound } from "next/navigation";
import { quotationFormDefaults, quotationFormMasters } from "@/lib/quotation-form-data";
import { QuotationForm } from "../../QuotationForm";

export default async function EditQuotationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [masters, source] = await Promise.all([quotationFormMasters(), quotationFormDefaults(id)]);
  if (!source) notFound();

  return (
    <div>
      <h1 className="mb-6 text-lg font-bold text-slate-800">見積書 {source.voucher_no} - 編集</h1>
      <QuotationForm mode="edit" quotationId={id} {...masters} defaults={source.defaults} />
    </div>
  );
}
