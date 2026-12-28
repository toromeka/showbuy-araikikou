import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { todayInJapan, closingDayLabel } from "@/lib/closing-date";
import { PAYMENT_KINDS, supplierLedgers, type SupplierLedger } from "@/lib/supplier-ledger";

export const dynamic = "force-dynamic";

// 仕入先元帳: 仕入先ごとに仕入と支払をまとめて見る（src/lib/supplier-ledger.ts）。
// 仕入先を選ばないと一覧（期間の仕入・支払・残高）、選ぶとその仕入先の締め日ごとの集計と伝票の明細。

const yen = (n: number) => Math.round(n).toLocaleString();
const slash = (d: string) => d.replaceAll("-", "/");
const isDate = (s: string | undefined) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export default async function SupplierLedgerPage({
  searchParams,
}: {
  searchParams: Promise<{ supplier?: string; from?: string; to?: string }>;
}) {
  const sp = await searchParams;
  const t = todayInJapan();
  const today = `${t.y}-${String(t.m).padStart(2, "0")}-${String(t.d).padStart(2, "0")}`;
  const settings = await prisma.company_settings.findUnique({ where: { id: 1 }, select: { payment_start_date: true } });
  const start = settings?.payment_start_date ? settings.payment_start_date.toISOString().slice(0, 10) : null;
  const yearAgo = `${t.y - 1}-${String(t.m).padStart(2, "0")}-01`;
  const from = isDate(sp.from) ? sp.from! : (start ?? yearAgo);
  const to = isDate(sp.to) ? sp.to! : today;
  const code = sp.supplier?.trim() || undefined;
  const ledgers = from <= to ? await supplierLedgers(from, to, code) : [];
  const q = (extra: Record<string, string>) => new URLSearchParams({ from, to, ...extra }).toString();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="mb-2 text-lg font-bold text-slate-800">仕入先元帳</h1>
        <p className="text-sm text-slate-600">
          仕入先ごとに、仕入伝票と支払伝票を締め日ごとにまとめて、残高の動きを見ます。期間の始めの残高を0として計算します
          {start && `（期間の始めの既定は、仕入・支払の集計開始日 ${slash(start)}）`}。消費税は仕入支払更新と同じく締めごとに計算します。
          仕入支払更新を実行していなくても、伝票から計算します。
        </p>
      </div>

      <form className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4">
        {code && <input type="hidden" name="supplier" value={code} />}
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">期間の始め</span>
          <input type="date" name="from" defaultValue={from} className="input" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">期間の終わり</span>
          <input type="date" name="to" defaultValue={to} className="input" />
        </label>
        <button type="submit" className="rounded border border-blue-300 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100">
          表示
        </button>
        {code && (
          <Link href={`/supplier-ledger?${q({})}`} className="ml-2 py-2 text-sm text-blue-600 hover:underline">
            ← 仕入先の一覧に戻る
          </Link>
        )}
      </form>

      {from > to ? (
        <p className="rounded bg-red-50 px-4 py-3 text-sm text-red-600">期間の終わりは、期間の始めと同じか後の日付にしてください。</p>
      ) : code ? (
        ledgers[0] ? (
          <Detail l={ledgers[0]} />
        ) : (
          <p className="text-sm text-slate-500">仕入先「{code}」が見つかりません。</p>
        )
      ) : (
        <Overview ledgers={ledgers} q={q} />
      )}
    </div>
  );
}

function Overview({ ledgers, q }: { ledgers: SupplierLedger[]; q: (extra: Record<string, string>) => string }) {
  if (ledgers.length === 0) return <p className="text-sm text-slate-500">この期間の仕入伝票・支払伝票はありません。</p>;
  const total = (f: (l: SupplierLedger) => number) => ledgers.reduce((a, l) => a + f(l), 0);
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <p className="mb-3 text-xs text-slate-500">
        「残高は仕入の何か月分」は、期間の終わりの残高を、直近3回の締めの仕入（税込）の平均で割ったものです。翌月払いの仕入先なら約1か月分になります。
        大きい仕入先は、支払伝票の抜け（手形の支払など）や翌々月払いの可能性があります（1.5か月分を超えると色が付きます）。仕入先名を押すと明細を見られます。
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1000px] text-sm">
          <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
            <tr>
              <th className="pb-2">仕入先</th>
              <th className="pb-2">締日</th>
              <th className="pb-2 text-right">仕入（税抜）</th>
              <th className="pb-2 text-right">消費税</th>
              <th className="pb-2 text-right">支払</th>
              <th className="pb-2 text-right">うち手形</th>
              <th className="pb-2 text-right">残高</th>
              <th className="pb-2 text-right">残高は仕入の何か月分</th>
              <th className="pb-2 pl-4">最後の支払</th>
            </tr>
          </thead>
          <tbody>
            {ledgers.map((l) => {
              const warn = l.monthsOfPurchases !== null && l.monthsOfPurchases > 1.5;
              return (
                <tr key={l.code} className={`border-b border-slate-50 ${warn ? "bg-amber-50" : ""}`}>
                  <td className="py-2">
                    <Link href={`/supplier-ledger?${q({ supplier: l.code })}`} className="text-blue-600 hover:underline">
                      {l.code} {l.name}
                    </Link>
                    {!l.is_active && <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-xs text-slate-600">無効（仕入支払更新の対象外）</span>}
                  </td>
                  <td className="py-2 text-xs text-slate-500">{closingDayLabel(l.closing_day)}</td>
                  <td className="py-2 text-right">{yen(l.purchase)}</td>
                  <td className="py-2 text-right">{yen(l.tax)}</td>
                  <td className="py-2 text-right">{yen(l.payment)}</td>
                  <td className="py-2 text-right">{l.byKind["手形"] ? yen(l.byKind["手形"]) : ""}</td>
                  <td className={`py-2 text-right font-semibold ${l.balance < 0 ? "text-red-600" : ""}`}>{yen(l.balance)}</td>
                  <td className={`py-2 text-right ${warn ? "font-semibold text-amber-800" : ""}`}>
                    {l.monthsOfPurchases === null ? "" : `${l.monthsOfPurchases.toFixed(1)}か月分`}
                  </td>
                  <td className="py-2 pl-4 text-xs text-slate-500">{l.lastPaymentDate ? slash(l.lastPaymentDate) : "なし"}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-200 font-semibold text-slate-800">
              <td className="pt-2" colSpan={2}>
                合計（{ledgers.length}社）
              </td>
              <td className="pt-2 text-right">{yen(total((l) => l.purchase))}</td>
              <td className="pt-2 text-right">{yen(total((l) => l.tax))}</td>
              <td className="pt-2 text-right">{yen(total((l) => l.payment))}</td>
              <td className="pt-2 text-right">{yen(total((l) => l.byKind["手形"]))}</td>
              <td className="pt-2 text-right">{yen(total((l) => l.balance))}</td>
              <td colSpan={2}></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

function Detail({ l }: { l: SupplierLedger }) {
  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="text-base font-bold text-slate-800">
          {l.code} {l.name}
          {!l.is_active && <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-xs font-normal text-slate-600">無効（仕入支払更新の対象外）</span>}
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          {closingDayLabel(l.closing_day)}
          {l.payment_day ? `・支払日 ${l.payment_day >= 31 ? "月末" : `${l.payment_day}日`}` : ""}
          {l.monthsOfPurchases !== null && `・残高は直近の仕入の約${l.monthsOfPurchases.toFixed(1)}か月分`}
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
              <tr>
                <th className="pb-2">締め日</th>
                <th className="pb-2 text-right">仕入（税抜）</th>
                <th className="pb-2 text-right">消費税</th>
                {PAYMENT_KINDS.map((k) => (
                  <th key={k} className="pb-2 text-right">
                    支払:{k}
                  </th>
                ))}
                <th className="pb-2 text-right">支払計</th>
                <th className="pb-2 text-right">残高</th>
              </tr>
            </thead>
            <tbody>
              {l.periods.map((p) => (
                <tr key={p.to} className="border-b border-slate-50">
                  <td className="py-1.5">
                    <a href={`#p-${p.to}`} className="text-blue-600 hover:underline">
                      {slash(p.to)}
                    </a>
                    {p.partial && <span className="ml-1 text-xs text-slate-400">（途中）</span>}
                  </td>
                  <td className="py-1.5 text-right">{yen(p.purchase)}</td>
                  <td className="py-1.5 text-right">{yen(p.tax)}</td>
                  {PAYMENT_KINDS.map((k) => (
                    <td key={k} className="py-1.5 text-right">
                      {p.byKind[k] ? yen(p.byKind[k]) : ""}
                    </td>
                  ))}
                  <td className="py-1.5 text-right">{yen(p.payment)}</td>
                  <td className={`py-1.5 text-right font-semibold ${p.balance < 0 ? "text-red-600" : ""}`}>{yen(p.balance)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-slate-200 font-semibold text-slate-800">
                <td className="pt-2">合計</td>
                <td className="pt-2 text-right">{yen(l.purchase)}</td>
                <td className="pt-2 text-right">{yen(l.tax)}</td>
                {PAYMENT_KINDS.map((k) => (
                  <td key={k} className="pt-2 text-right">
                    {l.byKind[k] ? yen(l.byKind[k]) : ""}
                  </td>
                ))}
                <td className="pt-2 text-right">{yen(l.payment)}</td>
                <td className="pt-2 text-right">{yen(l.balance)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="mb-3 text-sm font-bold text-slate-700">伝票の明細</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
              <tr>
                <th className="pb-2">日付</th>
                <th className="pb-2">伝票</th>
                <th className="pb-2">内容</th>
                <th className="pb-2 text-right">仕入（税抜）</th>
                <th className="pb-2 text-right">支払</th>
                <th className="pb-2 text-right">残高</th>
              </tr>
            </thead>
            <tbody>
              {l.periods.map((p) => (
                <PeriodRows key={p.to} p={p} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function PeriodRows({ p }: { p: SupplierLedger["periods"][number] }) {
  return (
    <>
      {p.entries.map((e) =>
        e.kind === "purchase" ? (
          <tr key={`p${e.id}`} className="border-b border-slate-50">
            <td className="py-1.5 text-slate-600">{slash(e.date)}</td>
            <td className="py-1.5">
              <Link href={`/purchase-vouchers/${e.id}`} className="text-blue-600 hover:underline">
                仕入 {e.voucher_no}
              </Link>
            </td>
            <td className="py-1.5 text-xs text-slate-500">{e.note}</td>
            <td className="py-1.5 text-right">{yen(e.amount)}</td>
            <td></td>
            <td></td>
          </tr>
        ) : (
          <tr key={`y${e.id}`} className="border-b border-slate-50 bg-violet-50/50">
            <td className="py-1.5 text-slate-600">{slash(e.date)}</td>
            <td className="py-1.5">
              <Link href={`/payment-vouchers/${e.id}`} className="text-blue-600 hover:underline">
                支払 {e.voucher_no}
              </Link>
            </td>
            <td className="py-1.5 text-xs text-slate-600">
              {e.lines
                .map((ln) => `${ln.kind} ${yen(ln.amount)}${ln.note ? `（${ln.note}）` : ""}${ln.bill_due_date ? `・決済日 ${slash(ln.bill_due_date)}` : ""}`)
                .join("、")}
            </td>
            <td></td>
            <td className="py-1.5 text-right">{yen(e.amount)}</td>
            <td></td>
          </tr>
        ),
      )}
      <tr id={`p-${p.to}`} className="border-b-2 border-slate-200 bg-orange-50 text-sm">
        <td className="py-1.5 font-semibold" colSpan={2}>
          {slash(p.to)} 締め{p.partial ? "（途中）" : ""}
        </td>
        <td className="py-1.5 text-xs text-slate-600">消費税 {yen(p.tax)}</td>
        <td className="py-1.5 text-right">{yen(p.purchase)}</td>
        <td className="py-1.5 text-right">{yen(p.payment)}</td>
        <td className={`py-1.5 text-right font-semibold ${p.balance < 0 ? "text-red-600" : ""}`}>{yen(p.balance)}</td>
      </tr>
    </>
  );
}
