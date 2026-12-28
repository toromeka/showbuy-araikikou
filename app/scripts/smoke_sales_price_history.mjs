// 売上伝票の売上単価の欄でF8（売上履歴）の動作確認。
// - その得意先にその商品を売った明細だけが、新しい順に出る（他の得意先の明細は出ない）
// - ↑↓とEnterで選んだ履歴の単価が売上単価に入る。Escで閉じる
// - 手打ち用コード（1）の明細は、品名が同じものだけが出る
// - 得意先が未入力なら、その旨を表示する
// 得意先 0006・0007 が登録されていること。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_sales_price_history.mjs
// 作ったテスト用のデータは最後に削除する。

import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? env.match(/^DATABASE_URL="?([^"\n]+)"?/m)?.[1] });
await db.connect();

const PRODUCT = "T9P001";
const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

async function cleanup() {
  await db.query(`DELETE FROM sales_vouchers WHERE voucher_no LIKE 'T93%'`);
  await db.query(`DELETE FROM products WHERE code = $1`, [PRODUCT]);
}

async function setup() {
  await cleanup();
  await db.query(`INSERT INTO products (code, name, sale_price_1) VALUES ($1, '履歴テスト商品', 1000)`, [PRODUCT]);
  const rows = [
    ["T93001", "0006", "2026-06-01", PRODUCT, "履歴テスト商品", 1200],
    ["T93002", "0006", "2026-09-01", PRODUCT, "履歴テスト商品", 1300],
    ["T93003", "0007", "2026-10-01", PRODUCT, "履歴テスト商品", 9999],
    ["T93004", "0006", "2026-08-01", "1", "スモーク手打ち品", 777],
    ["T93005", "0006", "2026-08-02", "1", "別の手打ち品", 555],
  ];
  for (const [no, cust, d, code, name, price] of rows) {
    const v = await db.query(
      `INSERT INTO sales_vouchers (voucher_no, customer_code, voucher_date, tax_rate, sales_amount, tax_amount) VALUES ($1,$2,$3,10,$4,$5) RETURNING id`,
      [no, cust, d, price * 2, price / 5],
    );
    await db.query(
      `INSERT INTO sales_voucher_lines (voucher_id, line_no, product_code, product_name, quantity, sale_price, sale_amount, cost_price) VALUES ($1, 1, $2, $3, 2, $4, $5, 800)`,
      [v.rows[0].id, code, name, price, price * 2],
    );
  }
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const dialog = page.locator('[data-testid="price-history-dialog"]');
const price = page.locator('input[aria-label="売上単価"]').first();

async function newVoucher(customer, code, name) {
  await page.goto(`${BASE_URL}/sales-vouchers/new`);
  await page.waitForSelector('input[aria-label="商品コード"]');
  if (customer) await page.fill('input[placeholder="コード入力 or F8で検索"]', customer);
  if (code) {
    await page.locator('input[aria-label="商品コード"]').first().fill(code);
    await page.locator('input[aria-label="商品コード"]').first().press("Enter");
    if (code !== "1") await page.waitForFunction(() => document.querySelector('input[aria-label="商品名"]')?.value === "履歴テスト商品");
  }
  if (name) await page.locator('input[aria-label="商品名"]').first().fill(name);
}

try {
  await setup();
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  // 1. 商品コードのある明細
  await newVoucher("0006", PRODUCT);
  await price.press("F8");
  await dialog.locator("tbody tr", { hasText: "T93" }).first().waitFor({ timeout: 15000 });
  const rows = await dialog.locator("tbody tr").allTextContents();
  log(
    "history shows only this customer's sales, newest first",
    rows.length === 2 && rows[0].includes("2026/09/01") && rows[0].includes("1,300") && rows[1].includes("2026/06/01") && rows[1].includes("1,200"),
    JSON.stringify(rows),
  );
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  log("ArrowDown + Enter puts the selected price", (await price.inputValue()) === "1200" && (await dialog.count()) === 0, await price.inputValue());
  await price.press("F8");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  log("Escape closes and keeps the price", (await dialog.count()) === 0 && (await price.inputValue()) === "1200");

  // 2. 手打ち用コード（品名が同じものだけ）
  await newVoucher("0006", "1", "スモーク手打ち品");
  await price.press("F8");
  await dialog.locator("tbody tr", { hasText: "T93" }).first().waitFor({ timeout: 15000 });
  const hw = await dialog.locator("tbody tr").allTextContents();
  log("handwrite code: same product name only", hw.length === 1 && hw[0].includes("777"), JSON.stringify(hw));
  await page.keyboard.press("Enter");
  log("handwrite code: price set", (await price.inputValue()) === "777");

  // 3. 得意先が未入力
  await newVoucher(null, PRODUCT);
  await price.press("F8");
  await dialog.waitFor();
  log("no customer: message shown", (await dialog.textContent()).includes("先に得意先を入力してください"));
  await page.keyboard.press("Escape");

  // 4. スマホ向けの「履歴」ボタン
  await newVoucher("0007", PRODUCT);
  await page.locator('td:has(input[aria-label="売上単価"]) button:has-text("履歴")').first().click();
  await dialog.locator("tbody tr", { hasText: "T93" }).first().waitFor({ timeout: 15000 });
  const other = await dialog.locator("tbody tr").allTextContents();
  log("history button opens the same list (customer 0007)", other.length === 1 && other[0].includes("9,999"), JSON.stringify(other));
} catch (e) {
  log("unexpected error", false, String(e));
} finally {
  await cleanup();
  await browser.close();
  await db.end();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
