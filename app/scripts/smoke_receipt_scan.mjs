// 入金チェックリストの読み取り（/receipt-scan）の動作確認。AIは呼ばず、AIが読み取った結果をDBに直接入れて、その後の流れを確かめる。
// - 確認の画面で、最後のページの合計との検算・伝票計の不一致・伝票番号の抜けが表示される
// - 金額を直すと検算が「一致」になる
// - 取り込むと入金伝票になる（手数料・相殺は区分「その他」、備考の「12/10」は「入金日 2026/12/10」、手形No も入る）
// - 取り込み後は「取り込み済み」になり、同じ内容は二度と取り込めない
// - 元の書類を開ける
// 得意先 0006 が登録されていること。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_receipt_scan.mjs
// テスト用の読み取り結果と入金伝票は、最後に削除する。

import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const DATABASE_URL = process.env.DATABASE_URL ?? env.match(/^DATABASE_URL="?([^"\n]+)"?/m)?.[1];
const db = new pg.Client({ connectionString: DATABASE_URL });
await db.connect();

// 実データと重ならない伝票番号（9で始まる6桁）。NO2 は抜け番として飛ばす
const base = 900000 + (Date.now() % 90000);
const [NO1, NO2, NO3] = [base, base + 1, base + 2].map(String);

const result = {
  vouchers: [
    {
      voucher_no: NO1,
      voucher_date: "2026-12-10",
      customer_code: "0006",
      customer_name: "テスト工業",
      lines: [
        { category: "振込", amount: 40084, note: "12/10", bill_due_date: "", bill_no: "" },
        { category: "手数料", amount: 660, note: "", bill_due_date: "", bill_no: "" },
      ],
      printed_total: 40744,
    },
    {
      voucher_no: NO3,
      voucher_date: "2026-12-12",
      customer_code: "6", // 先頭の0が落ちていても、4桁にそろえて取り込む
      customer_name: "テスト工業",
      lines: [
        // わざと読み違えた金額（正しくは 100000）
        { category: "手形", amount: 10000, note: "", bill_due_date: "2027-02-20", bill_no: "A123" },
        { category: "相殺", amount: 2000, note: "", bill_due_date: "", bill_no: "" },
      ],
      printed_total: 102000,
    },
  ],
  totals: { cash: 0, transfer: 40084, fee: 660, bill: 100000, offset: 2000, other: 0, total: 142744 },
  notes: ["テスト用のメモ"],
};

const { rows } = await db.query(
  `INSERT INTO receipt_scans (status, result, usage, finished_at) VALUES ('done', $1, $2, now()) RETURNING id`,
  [JSON.stringify(result), JSON.stringify({ input_tokens: 25000, output_tokens: 20000 })],
);
const scanId = rows[0].id;
await db.query(
  `INSERT INTO receipt_scan_files (scan_id, seq, name, media_type, data) VALUES ($1, 1, 'checklist.pdf', 'application/pdf', $2)`,
  [scanId, Buffer.from("%PDF-1.4 test")],
);

let secondId = null;
const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage();
page.on("dialog", (d) => d.accept());
const mainText = async () => (await page.textContent("main")).replace(/\s+/g, "");

try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  // 一覧
  await page.goto(`${BASE_URL}/receipt-scan`);
  let text = await mainText();
  log("list shows the scan", text.includes("checklist.pdf") && text.includes("読み取り済み（未取り込み）") && text.includes("2件"));

  // 確認の画面: 検算が合わない
  await page.goto(`${BASE_URL}/receipt-scan/${scanId}`);
  await page.waitForSelector('section[aria-label="検算"]');
  text = await mainText();
  log("check shows mismatch of 手形計", text.includes("合わない所があります") && text.includes("手形計100,00010,000-90,000"));
  log("voucher total mismatch listed", text.includes(`${NO3}（伝票計102,000/明細12,000）`));
  log("missing voucher no listed", text.includes(`伝票番号の抜け:${NO2}`));
  log("AI note and cost shown", text.includes("AIからのメモ:テスト用のメモ") && text.includes("約75円"));
  log("customer name from master shown", text.includes("テスト工業株式会社"));

  // 金額を直す
  const amount = page.locator(`tbody[data-voucher="${NO3}"] input[aria-label="金額"]`).first();
  await amount.fill("100000");
  text = await mainText();
  log("after fixing, check is all ok", text.includes("印字された合計とすべて一致しています") && !text.includes("伝票計が合わない伝票"));

  // 内容を確認 → 取り込む
  await page.click('button:has-text("内容を確認")');
  await page.waitForSelector("text=取り込む内容", { timeout: 30000 });
  text = await mainText();
  log("preview counts 2 receipts", text.includes("取り込む伝票2件（明細4行）"), text.match(/取り込む伝票[^取]{0,30}/)?.[0]);
  await page.click('button:has-text("この内容で取り込む")');
  await page.waitForSelector("text=取り込みが完了しました", { timeout: 30000 });

  const lines = await db.query(
    `SELECT v.voucher_no, v.customer_code, v.subtotal_amount::int AS total, l.line_no, l.category, l.amount::int AS amount, l.note, l.bill_due_date::text AS due, l.bill_no
       FROM receipt_vouchers v JOIN receipt_voucher_lines l ON l.voucher_id = v.id
      WHERE v.voucher_no IN ($1, $2) ORDER BY v.voucher_no, l.line_no`,
    [NO1, NO3],
  );
  const got = lines.rows.map((r) => `${r.voucher_no}|${r.customer_code}|${r.total}|${r.category}|${r.amount}|${r.note ?? ""}|${r.due ?? ""}|${r.bill_no ?? ""}`);
  const want = [
    `${NO1}|0006|40744|振込|40084|入金日 2026/12/10||`,
    `${NO1}|0006|40744|その他|660|振込手数料||`,
    `${NO3}|0006|102000|手形|100000||2027-02-20|A123`,
    `${NO3}|0006|102000|その他|2000|相殺||`,
  ];
  log("receipt vouchers inserted correctly", JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));

  const st = await db.query(`SELECT status, result->'vouchers'->1->'lines'->0->>'amount' AS fixed FROM receipt_scans WHERE id = $1`, [scanId]);
  log("scan is imported and edits are saved", st.rows[0].status === "imported" && st.rows[0].fixed === "100000", JSON.stringify(st.rows[0]));

  await page.goto(`${BASE_URL}/receipt-scan/${scanId}`);
  text = await mainText();
  log("reopened page says imported, no import button", text.includes("取り込み済みです") && (await page.locator('button:has-text("内容を確認")').count()) === 0);

  // 同じリストをもう一度読み取った場合: 取り込み済みとして取り込まれない
  const again = await db.query(
    `INSERT INTO receipt_scans (status, result, finished_at) SELECT 'done', result, now() FROM receipt_scans WHERE id = $1 RETURNING id`,
    [scanId],
  );
  secondId = again.rows[0].id;
  await page.goto(`${BASE_URL}/receipt-scan/${secondId}`);
  await page.click('button:has-text("内容を確認")');
  await page.waitForSelector("text=取り込む内容", { timeout: 30000 });
  text = await mainText();
  log(
    "same list again: all already imported, no import button",
    text.includes("取り込む伝票0件") && text.includes("取り込み済み2件") && (await page.locator('button:has-text("この内容で取り込む")').count()) === 0,
  );

  const file = await page.request.get(`${BASE_URL}/receipt-scan/${scanId}/files/1`);
  log("original file opens", file.status() === 200 && file.headers()["content-type"] === "application/pdf");
  const missing = await page.request.get(`${BASE_URL}/receipt-scan/${scanId}/files/9`);
  log("missing file is 404", missing.status() === 404);
} catch (e) {
  log("unexpected error", false, String(e));
} finally {
  await db.query(`DELETE FROM receipt_vouchers WHERE voucher_no IN ($1, $2, $3)`, [NO1, NO2, NO3]);
  await db.query(`DELETE FROM receipt_scans WHERE id = $1 OR id = $2`, [scanId, secondId]);
  await browser.close();
  await db.end();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
