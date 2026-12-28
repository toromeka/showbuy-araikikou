// 入力途中の内容の自動保存の確認。
// - 売上伝票を入力途中で読み込み直すと「入力途中の内容が残っています」が出て、「戻す」で戻る
// - 「捨てる」で消える。保存に成功したら消える（次の伝票の画面には出ない）
// - 入金伝票でも同じ
// 得意先 0006 が登録されていること。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_form_draft.mjs
// 作った伝票は最後に削除する。

import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? env.match(/^DATABASE_URL="?([^"\n]+)"?/m)?.[1] });
await db.connect();

const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const banner = page.locator('[data-testid="draft-banner"]');
const customer = page.locator('input[placeholder="コード入力 or F8で検索"]');
let savedId = null;

try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("draft:")).forEach((k) => localStorage.removeItem(k)));

  // 1. 売上伝票を入力途中で読み込み直す → 戻す
  await page.goto(`${BASE_URL}/sales-vouchers/new`);
  await page.waitForSelector('input[aria-label="商品コード"]');
  log("no banner when nothing was left", (await banner.count()) === 0);
  await customer.fill("0006");
  await page.locator('input[aria-label="商品コード"]').first().fill("1");
  await page.locator('input[aria-label="商品コード"]').first().press("Enter");
  await page.locator('input[aria-label="商品名"]').first().fill("自動保存テスト品");
  await page.locator('input[aria-label="売上単価"]').first().fill("1234");
  await page.waitForTimeout(500);
  await page.reload();
  await banner.waitFor({ timeout: 10000 });
  log("after reload: banner shown, form is empty", (await customer.inputValue()) === "");
  await banner.locator('button:has-text("戻す")').click();
  log(
    "restore brings back the input",
    (await customer.inputValue()) === "0006" &&
      (await page.locator('input[aria-label="商品名"]').first().inputValue()) === "自動保存テスト品" &&
      (await page.locator('input[aria-label="売上単価"]').first().inputValue()) === "1234" &&
      (await banner.count()) === 0,
  );

  // 2. 戻した後も保存され続ける → 捨てる
  await page.locator('input[aria-label="数量"]').first().fill("3");
  await page.waitForTimeout(500);
  await page.reload();
  await banner.waitFor({ timeout: 10000 });
  await banner.locator('button:has-text("捨てる")').click();
  await page.reload();
  await page.waitForSelector('input[aria-label="商品コード"]');
  await page.waitForTimeout(800);
  log("discard removes the draft", (await banner.count()) === 0);

  // 3. 保存に成功したら消える
  await customer.fill("0006");
  await page.locator('input[aria-label="商品コード"]').first().fill("1");
  await page.locator('input[aria-label="商品コード"]').first().press("Enter");
  await page.locator('input[aria-label="商品名"]').first().fill("自動保存→保存");
  await page.locator('input[aria-label="売上単価"]').first().fill("100");
  await page.waitForTimeout(400);
  await page.click('main button[type="submit"]:has-text("保存")');
  await page.waitForURL(/\/sales-vouchers\/new\?saved=\d+/, { timeout: 15000 });
  savedId = new URL(page.url()).searchParams.get("saved");
  await page.waitForTimeout(800);
  const left = await page.evaluate(() => localStorage.getItem("draft:sales:new"));
  log("saved → draft cleared, no banner on the next voucher", left === null && (await banner.count()) === 0, String(left).slice(0, 60));

  // 4. 入金伝票
  await page.goto(`${BASE_URL}/receipt-vouchers/new`);
  await customer.waitFor();
  await customer.fill("0006");
  await page.locator("main tbody tr").first().locator('input[type="number"]').fill("5555");
  await page.waitForTimeout(500);
  await page.reload();
  await banner.waitFor({ timeout: 10000 });
  await banner.locator('button:has-text("戻す")').click();
  log("receipt: restore", (await page.locator("main tbody tr").first().locator('input[type="number"]').inputValue()) === "5555" && (await customer.inputValue()) === "0006");
  await banner.count();
} catch (e) {
  log("unexpected error", false, String(e));
} finally {
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("draft:")).forEach((k) => localStorage.removeItem(k))).catch(() => {});
  if (savedId) await db.query(`DELETE FROM sales_vouchers WHERE id = $1`, [savedId]);
  await browser.close();
  await db.end();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
