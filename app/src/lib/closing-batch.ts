import { closingDateOfMonth } from "@/lib/closing-date";

// 請求更新・仕入支払更新の「まとめて実行」（締め日ごとに、複数の月を古い順に続けて締める）の共通部分。
// 1回分の締め（締日・基準日）を「手順」と呼び、月の範囲と締日から手順の一覧を作る。
// DBには触れないので、画面（ブラウザ）からも使える。

// 一度にまとめて締められる月数の上限（間違えて何年分も締めないように）
export const MAX_BATCH_MONTHS = 24;

export type BatchStep = { closingDay: number; asOfDate: string };

// まとめて実行の結果（手順ごと）。金額は対象の得意先・仕入先の合計
export type BatchStepSummary = {
  closing_day: number;
  as_of_date: string;
  count: number; // 締めた得意先・仕入先の数（0なら締めなかった）
  skipped_closed: number; // その基準日まで締め済みだった数
  previous_balance: number;
  amount: number; // 売上金額・仕入金額
  tax_amount: number;
  paid_amount: number; // 入金額・支払額
  balance: number; // 今回請求額・今回支払額
  closing_id?: string; // 実行したときの請求更新・仕入支払更新の番号
  items: BatchStepItem[]; // 得意先・仕入先ごとの内訳
};

export type BatchStepItem = {
  code: string;
  name: string;
  previous_balance: number;
  amount: number;
  tax_amount: number;
  paid_amount: number;
  balance: number;
};

export type BatchResult = { steps: BatchStepSummary[]; excludedFuture: BatchStep[]; error?: string };

// "2025-10" → { y: 2025, m: 10 }
export function parseMonth(s: string): { y: number; m: number } | null {
  const m = s.match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return mo >= 1 && mo <= 12 ? { y, m: mo } : null;
}

// 開始の月〜終了の月の各月の、各締日の締め日を、古い順に並べる。今日より後の締め日は除き、excludedFuture に入れる
export function batchSteps(
  closingDays: number[],
  fromMonth: string,
  toMonth: string,
  today: string,
): { steps: BatchStep[]; excludedFuture: BatchStep[]; error?: string } {
  const from = parseMonth(fromMonth);
  const to = parseMonth(toMonth);
  if (!from || !to) return { steps: [], excludedFuture: [], error: "開始の月・終了の月を選んでください。" };
  const months = (to.y - from.y) * 12 + (to.m - from.m) + 1;
  if (months < 1) return { steps: [], excludedFuture: [], error: "終了の月は、開始の月と同じか後の月にしてください。" };
  if (months > MAX_BATCH_MONTHS) return { steps: [], excludedFuture: [], error: `一度にまとめて締められるのは${MAX_BATCH_MONTHS}か月分までです。` };

  const all: BatchStep[] = [];
  for (let i = 0; i < months; i++) {
    const y = from.y + Math.floor((from.m - 1 + i) / 12);
    const m = ((from.m - 1 + i) % 12) + 1;
    for (const day of new Set(closingDays)) all.push({ closingDay: day, asOfDate: closingDateOfMonth(day, y, m) });
  }
  all.sort((a, b) => (a.asOfDate === b.asOfDate ? a.closingDay - b.closingDay : a.asOfDate < b.asOfDate ? -1 : 1));
  return { steps: all.filter((s) => s.asOfDate <= today), excludedFuture: all.filter((s) => s.asOfDate > today) };
}

// プレビュー（実際に締めたらどうなるかを、トランザクションの中で締めてから取り消して確かめる）で、
// トランザクションを取り消すために投げる
export class BatchPreviewRollback extends Error {
  constructor(public result: BatchStepSummary[]) {
    super("preview");
  }
}
