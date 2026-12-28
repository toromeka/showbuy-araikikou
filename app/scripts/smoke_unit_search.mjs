// 明細の単位の欄のF8（単位の一覧）の動作確認。
// - 候補の並び: 商品マスタの単位 → この商品で使った単位 → 同じ規格 → 似た商品名 → よく使う単位
// - ↑↓とEnterで選ぶと単位に入る。絞り込み・一覧に無い単位の直接入力・「一覧」ボタン
// - 仕入伝票・見積書でも開ける。見積書では単位の欄のEnterで保存されない
// 得意先 0006・仕入先が1件以上登録されていること。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_unit_search.mjs
// 作ったテスト用のデータは最後に削除する。

import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? env.match(/^DATABASE_URL="?([^"\n]+)"?/m)?.[1] });
await db.connect();

const PRODUCT = "T9P003";
const UNIT_MASTER = "ｾｯﾄT";
const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

async function cleanup() {
  await db.query(`DELETE FROM sales_vouchers WHERE voucher_no LIKE 'T90%'`);
  await db.query(`DELETE FROM purchase_vouchers WHERE voucher_no LIKE 'T90%'`);
  await db.query(`DELETE FROM quotations WHERE voucher_no LIKE 'T90%'`);
  await db.query(`DELETE FROM products WHERE code = $1`, [PRODUCT]);
  await db.query(`DELETE FROM units WHERE code = $1`, [UNIT_MASTER]);
}

let qid;
async function setup() {
  await cleanup();
  await db.query(`INSERT INTO units (code, name) VALUES ($1, $1)`, [UNIT_MASTER]);
  await db.query(`INSERT INTO products (code, name, spec, unit_code) VALUES ($1, '単位テスト六角ボルト', 'M8X30T', $2)`, [PRODUCT, UNIT_MASTER]);
  const sale = async (no, code, name, spec, unit) => {
    const v = await db.query(
      `INSERT INTO sales_vouchers (voucher_no, customer_code, voucher_date, tax_rate, sales_amount, tax_amount) VALUES ($1, '0006', '2026-11-01', 10, 100, 10) RETURNING id`,
      [no],
    );
    await db.query(
      `INSERT INTO sales_voucher_lines (voucher_id, line_no, product_code, product_name, spec, unit, quantity, sale_price, sale_amount) VALUES ($1, 1, $2, $3, $4, $5, 1, 100, 100)`,
      [v.rows[0].id, code, name, spec, unit],
    );
  };
  // この商品で「本」を2回
  await sale("T90001", PRODUCT, "単位テスト六角ボルト", "M8X30T", "本");
  await sale("T90002", PRODUCT, "単位テスト六角ボルト", "M8X30T", "本");
  // 同じ規格（別の商品）で「箱」
  await sale("T90003", "1", "別の品物", "M8X30T", "箱");
  // 似た商品名（見積書）で「袋」
  const q = await db.query(`INSERT INTO quotations (voucher_no, customer_code, quotation_date) VALUES ('T90004', '0006', '2026-11-02') RETURNING id`);
  qid = q.rows[0].id;
  await db.query(
    `INSERT INTO quotation_lines (quotation_id, line_no, product_code, product_name, unit, quantity, quote_price) VALUES ($1, 1, '1', '単位テスト六角ボルト長', '袋', 1, 100)`,
    [qid],
  );
  // 仕入伝票（仕入側の候補にも入る）
  const sup = (await db.query(`SELECT code FROM suppliers WHERE is_active ORDER BY code LIMIT 1`)).rows[0].code;
  const pv = await db.query(
    `INSERT INTO purchase_vouchers (voucher_no, supplier_code, voucher_date, tax_rate, subtotal_amount, tax_amount) VALUES ('T90005', $1, '2026-11-03', 10, 100, 10) RETURNING id`,
    [sup],
  );
  await db.query(
    `INSERT INTO purchase_voucher_lines (voucher_id, line_no, product_code, product_name, unit, quantity, cost_price, cost_amount) VALUES ($1, 1, '1', '関係ない品', 'ﾀﾞｰｽ', 1, 100, 100)`,
    [pv.rows[0].id],
  );
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const dialog = page.locator('[data-testid="unit-dialog"]');
const unit = page.locator('input[aria-label="単位"]').first();
const rowsOf = async () => (await dialog.locator("tbody tr").allTextContents()).map((t) => t.replace(/\s+/g, ""));

try {
  await setup();
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  // 1. 売上伝票: 商品を選ぶと商品マスタの単位が入る。F8で候補
  await page.goto(`${BASE_URL}/sales-vouchers/new`);
  await page.locator('input[aria-label="商品コード"]').first().fill(PRODUCT);
  await page.locator('input[aria-label="商品コード"]').first().press("Enter");
  await page.waitForFunction((u) => document.querySelector('input[aria-label="単位"]')?.value === u, UNIT_MASTER);
  await unit.fill("");
  await unit.press("F8");
  await dialog.locator("tbody tr", { hasText: "回" }).first().waitFor({ timeout: 15000 });
  const rows = await rowsOf();
  const order = rows.slice(0, 4).map((r) => r.split(/商品マスタ|この商品|同じ規格|似た商品名|よく使う/)[0]);
  log(
    "order: master, this product, same spec, similar name",
    JSON.stringify(order) === JSON.stringify([UNIT_MASTER, "本", "箱", "袋"]) &&
      rows[0].includes("商品マスタ") && rows[1].includes("この商品2回") && rows[2].includes("同じ規格") && rows[3].includes("似た商品名"),
    JSON.stringify(rows.slice(0, 5)),
  );
  log("frequent units also listed", rows.some((r) => r.startsWith("ﾀﾞｰｽよく使う")), "");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  log("ArrowDown + Enter sets the unit", (await unit.inputValue()) === "本" && (await dialog.count()) === 0, await unit.inputValue());

  // 2. 「一覧」ボタン → 絞り込み → 選択 / 一覧に無い単位
  await page.locator('button:has-text("一覧")').first().click();
  await dialog.locator("tbody tr", { hasText: "回" }).first().waitFor({ timeout: 15000 });
  await page.fill('[data-testid="unit-dialog-input"]', "箱");
  log("filter narrows the list", (await dialog.locator("tbody tr").count()) === 1);
  await page.keyboard.press("Enter");
  log("filter + Enter sets the unit", (await unit.inputValue()) === "箱");
  await unit.press("F8");
  await dialog.locator("tbody tr", { hasText: "回" }).first().waitFor({ timeout: 15000 });
  await page.fill('[data-testid="unit-dialog-input"]', "ｶﾞﾛﾝ");
  await page.keyboard.press("Enter");
  log("a unit not in the list can be entered", (await unit.inputValue()) === "ｶﾞﾛﾝ");
  await unit.press("F8");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  log("Escape closes and keeps the unit", (await dialog.count()) === 0 && (await unit.inputValue()) === "ｶﾞﾛﾝ");

  // 3. 仕入伝票
  await page.goto(`${BASE_URL}/purchase-vouchers/new`);
  await unit.waitFor();
  await unit.press("F8");
  await dialog.locator("tbody tr", { hasText: "回" }).first().waitFor({ timeout: 15000 });
  log("purchase voucher: list opens", (await rowsOf()).some((r) => r.startsWith("ﾀﾞｰｽ")));
  await page.keyboard.press("Escape");

  // 4. 見積書: F8で開き、単位の欄のEnterでは保存されない
  await page.goto(`${BASE_URL}/quotations/${qid}/edit`);
  await unit.waitFor();
  await unit.press("F8");
  await dialog.locator("tbody tr", { hasText: "回" }).first().waitFor({ timeout: 15000 });
  const qrows = await rowsOf();
  log("quotation: list opens (similar name → 本 from this name's product)", qrows.length > 0, JSON.stringify(qrows.slice(0, 3)));
  await page.keyboard.press("Escape");
  await unit.press("Enter");
  await page.waitForTimeout(1000);
  log("quotation: Enter in unit does not save", page.url().endsWith(`/quotations/${qid}/edit`));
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
