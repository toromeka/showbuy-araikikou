import { prisma } from "@/lib/prisma";
import type { PrintedPdf } from "@/lib/pdf";
import { htmlToPdfBuffer } from "@/lib/pdf";
import { quotationHtml } from "@/lib/print/quotation-layout";

// 見積書PDF。用紙のレイアウト（今お使いの御見積書に合わせたもの）は src/lib/print/quotation-layout.ts
// tax_calculated は「見積単価に消費税を含めたかどうか」を示すだけのフラグなので、下部の注記の文言だけを切り替える。
export async function quotationPdf(id: string): Promise<PrintedPdf | null> {
  if (!/^\d+$/.test(id)) return null;

  const quotation = await prisma.quotations.findUnique({
    where: { id: BigInt(id) },
    include: {
      quotation_lines: { orderBy: { line_no: "asc" } },
      customers: true,
    },
  });
  if (!quotation) return null;

  const company = await prisma.company_settings.findUnique({ where: { id: 1 } });

  const html = quotationHtml(
    {
      voucherNo: quotation.voucher_no,
      date: quotation.quotation_date,
      customerName: quotation.customers.name1,
      customerHonorific: quotation.customers.honorific,
      counterpartStaff: quotation.counterpart_staff,
      totalAmount: quotation.quote_amount,
      projectName1: quotation.project_name1,
      projectName2: quotation.project_name2,
      deliveryPlace: quotation.delivery_place,
      paymentTerms: quotation.payment_terms,
      deliveryTerms: quotation.delivery_terms,
      freightTerms: quotation.freight_terms,
      validUntil: quotation.valid_until_text,
      remarks: quotation.remarks,
      taxIncluded: quotation.tax_calculated,
      lines: quotation.quotation_lines.map((l) => ({
        level: l.level,
        name: l.product_name,
        spec: l.spec,
        quantity: l.quantity,
        unit: l.unit,
        price: l.quote_price,
        amount: l.quote_amount,
      })),
    },
    company,
  );
  const pdf = await htmlToPdfBuffer(html, { top: "0", right: "0", bottom: "0", left: "0" });

  return { pdf, filename: `quotation-${quotation.voucher_no}.pdf` };
}
