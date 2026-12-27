// 読み取りの状態の表示（画面用）
export const SCAN_STATUS_LABELS: Record<string, string> = {
  reading: "読み取り中",
  done: "読み取り済み（未取り込み）",
  error: "エラー",
  imported: "取り込み済み",
  stuck: "中断",
};

// 読み取りが終わらないまま、この時間を過ぎたものは中断されたとみなす（読み取り中にアプリが再起動した場合など）
export const STUCK_MINUTES = 30;

export function scanStatus(s: { status: string; created_at: Date }): string {
  return s.status === "reading" && s.created_at.getTime() < Date.now() - STUCK_MINUTES * 60 * 1000 ? "stuck" : s.status;
}
