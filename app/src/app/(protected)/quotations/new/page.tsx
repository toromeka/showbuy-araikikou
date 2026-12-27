import { quotationFormDefaults, quotationFormMasters, todayStr } from "@/lib/quotation-form-data";
import { QuotationForm } from "../QuotationForm";

// 見積書の新規登録。?copy=見積書のID で、その見積書の内容を写して新しい見積書を作れる（見積日は今日）。
export default async function NewQuotationPage({
  searchParams,
}: {
  searchParams: Promise<{ copy?: string }>;
}) {
  const { copy } = await searchParams;
  const [masters, source] = await Promise.all([
    quotationFormMasters(),
    copy ? quotationFormDefaults(copy, { copy: true }) : Promise.resolve(null),
  ]);

  return (
    <div>
      <h1 className="mb-6 text-lg font-bold text-slate-800">
        見積書 - 新規登録
        {source && <span className="ml-2 text-sm font-normal text-slate-500">（見積書 {source.voucher_no} を写して作成）</span>}
      </h1>
      <QuotationForm mode="create" {...masters} today={todayStr()} defaults={source?.defaults} />
    </div>
  );
}
