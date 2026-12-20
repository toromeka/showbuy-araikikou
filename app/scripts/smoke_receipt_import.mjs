// 入金伝票のCSV取り込み（日計伝票取込の画面）の動作確認。
// - 入金伝票のCSVだけで取り込める（振込手数料・相殺は別の明細（その他）に分かれる）
// - 取り込んだ入金は、請求書発行の仮の請求書の「今回入金額」に入る
// - 同じCSVをもう一度取り込むと「取り込み済み」、金額を変えると「内容が違う」になる
// - 日計伝票の欄に入金伝票のCSVを選ぶとエラーになる
// 得意先 0006（20日締め）が登録されていて、2026/12/20 締めの期間がまだ請求更新されていないこと。
// 事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_receipt_import.mjs
// 取り込んだテスト用の入金伝票は、最後に削除する。

import { chromium } from "playwright";
import iconv from "iconv-lite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const CUSTOMER = "0006";
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arai-receipt-"));
// 実データと重ならない伝票番号（9で始まる6桁）
const base = 900000 + (Date.now() % 90000);
const NO1 = String(base);
const NO2 = String(base + 1);

const HEADER = "伝票日付,伝票番号,得意先コード,得意先名,区分,金額,手数料,相殺,手形決済日,入金日付";
function writeCsv(name, header, lines) {
  const filePath = path.join(tmpDir, name);
  fs.writeFileSync(filePath, iconv.encode([header, ...lines].join("\r\n") + "\r\n", "cp932"));
  return filePath;
}
const rows = (amount) => [
  `2026/12/10,${NO1},${CUSTOMER},テスト工業株式会社,振込,${amount},440,0,,2026/12/10`,
  `2026/12/12,${NO2},${CUSTOMER},テスト工業株式会社,現金,5000,0,0,,`,
];
const csvFirst = writeCsv("receipt1.csv", HEADER, rows(10440));
const csvChanged = writeCsv("receipt2.csv", HEADER, rows(20440));

const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
});
const page = await browser.newPage();
page.on("dialog", (d) => d.accept());

async function preview(files) {
  await page.goto(`${BASE_URL}/daily-import`);
  if (files.daily) await page.setInputFiles('input[name="file"]', files.daily);
  if (files.receipt) await page.setInputFiles('input[name="receipt_file"]', files.receipt);
  await page.click('button:has-text("内容を確認")');
  await page.waitForSelector("text=/取り込む内容|エラー（このままでは取り込めません）/", { timeout: 30000 });
  return (await page.textContent("main")).replace(/\s+/g, "");
}
async function receiptAmountOnInvoice() {
  await page.goto(`${BASE_URL}/invoices?customer=${CUSTOMER}&month=2026-12`);
  const cells = await page.locator('section[aria-label="請求書"] tbody tr').first().locator("td").allTextContents();
  return cells[5]; // 締め日・対象期間・前回請求残・売上・消費税・入金額
}
async function deleteReceipt(no) {
  await page.goto(`${BASE_URL}/receipt-vouchers?q=${no}`);
  const link = page.locator('tbody a[href^="/receipt-vouchers/"]').first();
  if ((await link.count()) === 0) return false;
  await link.click();
  await page.waitForURL(/\/receipt-vouchers\/\d+$/);
  await page.click('button:has-text("削除")');
  await page.waitForURL(`${BASE_URL}/receipt-vouchers`, { timeout: 10000 });
  return true;
}

try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });
  const before = await receiptAmountOnInvoice();

  // 1. 日計伝票の欄に入金伝票のCSV → エラー
  let text = await preview({ daily: csvFirst });
  log("receipt CSV in the daily slot is an error", text.includes("入金伝票のCSVが選ばれているようです"));

  // 2. 入金伝票のCSVだけで取り込む
  text = await preview({ receipt: csvFirst });
  log("preview: 2 receipt vouchers (3 lines)", text.includes("入金伝票取り込む伝票2件（明細3行）"), text.slice(text.indexOf("入金伝票取り込む"), text.indexOf("入金伝票取り込む") + 40));
  await page.click('button:has-text("この内容で取り込む")');
  await page.waitForSelector("text=取り込みが完了しました", { timeout: 60000 });
  log("import executed", true);

  // 3. 取り込んだ入金伝票（振込手数料は別の明細）
  await page.goto(`${BASE_URL}/receipt-vouchers?q=${NO1}`);
  await page.locator('tbody a[href^="/receipt-vouchers/"]').first().click();
  await page.waitForURL(/\/receipt-vouchers\/\d+$/);
  text = (await page.textContent("main")).replace(/\s+/g, "");
  log("transfer fee split into its own line", text.includes("10,000") && text.includes("振込手数料") && text.includes("440") && text.includes("10,440"), text.slice(0, 200));

  // 4. 請求書発行の仮の請求書の入金額に入る
  const after = await receiptAmountOnInvoice();
  const num = (s) => Number(String(s).replace(/[^\d-]/g, ""));
  log("draft invoice includes the imported receipts", num(after) - num(before) === 15440, `${before} → ${after}`);

  // 5. 同じCSVをもう一度 → 取り込み済み
  text = await preview({ receipt: csvFirst });
  log("same CSV again: already imported", text.includes("新しく取り込む伝票はありません") && text.includes("入金伝票取り込む伝票0件"));

  // 6. 金額を変えたCSV → 内容が違う
  text = await preview({ receipt: csvChanged });
  log("changed receipt reported as conflict", text.includes(`${NO1}:金額（登録済み10,440/CSV20,440）`));
} catch (e) {
  log("exception", false, String(e));
} finally {
  const cleaned = [await deleteReceipt(NO1).catch(() => false), await deleteReceipt(NO2).catch(() => false)];
  log("cleanup: test receipts deleted", cleaned.every(Boolean), JSON.stringify(cleaned));
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
