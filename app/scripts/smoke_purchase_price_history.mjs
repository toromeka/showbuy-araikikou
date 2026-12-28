// 仕入単価の欄でF8（仕入履歴）の動作確認。
// - 仕入伝票: その仕入先からその商品を仕入れた明細だけが新しい順に出る。Enterで仕入単価に入る
// - 仕入伝票: 仕入先が未入力なら、その旨を表示する
// - 売上伝票の仕入単価: 仕入先を問わず、その商品を仕入れた明細が仕入先名つきで出る。「履歴」ボタンでも開ける
// - 売上伝票の売上単価のF8（売上履歴）とは別に動く
// 仕入先 1001・得意先 0006 が登録されていること。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_purchase_price_history.mjs
// 作ったテスト用のデータ（仕入先 T9S01・商品 T9P002・伝票 T94…）は最後に削除する。

import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? env.match(/^DATABASE_URL="?([^"\n]+)"?/m)?.[1] });
await db.connect();

const PRODUCT = "T9P002";
const NAME = "仕入履歴テスト商品";
const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

async function cleanup() {
  await db.query(`DELETE FROM purchase_vouchers WHERE voucher_no LIKE 'T94%'`);
  await db.query(`DELETE FROM products WHERE code = $1`, [PRODUCT]);
  await db.query(`DELETE FROM suppliers WHERE code = 'T9S01'`);
}

async function setup() {
  await cleanup();
  await db.query(`INSERT INTO suppliers (code, name1) VALUES ('T9S01', '別の仕入先テスト')`);
  await db.query(`INSERT INTO products (code, name, sale_price_1) VALUES ($1, $2, 1000)`, [PRODUCT, NAME]);
  const rows = [
    ["T94001", "1001", "2026-06-01", 610],
    ["T94002", "1001", "2026-09-01", 620],
    ["T94003", "T9S01", "2026-10-01", 590],
  ];
  for (const [no, sup, d, price] of rows) {
    const v = await db.query(
      `INSERT INTO purchase_vouchers (voucher_no, supplier_code, voucher_date, tax_rate, subtotal_amount, total_amount) VALUES ($1,$2,$3,10,$4,$4) RETURNING id`,
      [no, sup, d, price * 5],
    );
    await db.query(
      `INSERT INTO purchase_voucher_lines (voucher_id, line_no, product_code, product_name, quantity, cost_price, cost_amount) VALUES ($1, 1, $2, $3, 5, $4, $5)`,
      [v.rows[0].id, PRODUCT, NAME, price, price * 5],
    );
  }
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const dialog = page.locator('[data-testid="price-history-dialog"]');
const cost = page.locator('input[aria-label="仕入単価"]').first();

async function open(path, partner) {
  await page.goto(`${BASE_URL}${path}`);
  await page.waitForSelector('input[aria-label="商品コード"]');
  if (partner) await page.fill('input[placeholder="コード入力 or F8で検索"]', partner);
  await page.locator('input[aria-label="商品コード"]').first().fill(PRODUCT);
  await page.locator('input[aria-label="商品コード"]').first().press("Enter");
  await page.waitForFunction((n) => document.querySelector('input[aria-label="商品名"]')?.value === n, NAME);
}

try {
  await setup();
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  // 1. 仕入伝票: この仕入先からの仕入だけ
  await open("/purchase-vouchers/new", "1001");
  await cost.press("F8");
  await dialog.locator("tbody tr", { hasText: "T94" }).first().waitFor({ timeout: 15000 });
  const rows = await dialog.locator("tbody tr").allTextContents();
  log(
    "purchase voucher: this supplier only, newest first",
    rows.length === 2 && rows[0].includes("2026/09/01") && rows[0].includes("620") && rows[1].includes("610"),
    JSON.stringify(rows),
  );
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  log("purchase voucher: ArrowDown + Enter puts the price", (await cost.inputValue()) === "610" && (await dialog.count()) === 0, await cost.inputValue());

  // 2. 仕入伝票: 仕入先が未入力
  await open("/purchase-vouchers/new", null);
  await cost.press("F8");
  await dialog.locator("text=先に仕入先を入力してください").waitFor({ timeout: 10000 }).catch(() => {});
  log("purchase voucher: no supplier → message", (await dialog.textContent()).includes("先に仕入先を入力してください"));
  await page.keyboard.press("Escape");

  // 3. 売上伝票の仕入単価: 全仕入先・仕入先名つき
  await open("/sales-vouchers/new", "0006");
  await cost.press("F8");
  await dialog.locator("tbody tr", { hasText: "T94" }).first().waitFor({ timeout: 15000 });
  const all = await dialog.locator("tbody tr").allTextContents();
  log(
    "sales voucher cost: all suppliers with names",
    all.length === 3 && all[0].includes("別の仕入先テスト") && all[0].includes("590") && all[1].includes("テスト仕入先"),
    JSON.stringify(all),
  );
  await page.keyboard.press("Enter");
  log("sales voucher cost: Enter puts the price", (await cost.inputValue()) === "590");

  // 4. 「履歴」ボタン（仕入単価）と、売上単価の履歴は別
  await page.locator('td:has(input[aria-label="仕入単価"]) button:has-text("履歴")').first().click();
  await dialog.locator("tbody tr", { hasText: "T94" }).first().waitFor({ timeout: 15000 });
  log("sales voucher cost: history button opens purchase history", (await dialog.textContent()).includes("仕入履歴"));
  await page.keyboard.press("Escape");
  await page.locator('input[aria-label="売上単価"]').first().press("F8");
  await dialog.waitFor();
  await page.waitForTimeout(1500);
  const t = await dialog.textContent();
  log("sale price F8 still opens sales history", t.includes("売上履歴") && !t.includes("T94"), t.slice(0, 80));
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
