// 売上伝票の新規入力でのEnterの順番の確認。
// - 一覧の「新規登録」を押すと得意先の欄にカーソルがある
// - 得意先 → 明細の商品コード → 商品名 → 単位 → 数量 → 仕入単価 → 売上単価 → 備考1 → 備考2 → 次の明細行の商品コード（行が増える）
// - 保存すると、何も入っていない明細行は登録されない
// 得意先 0006 が登録されていること。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_sales_enter_flow.mjs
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
let savedId = null;

// 今カーソルがある欄（明細なら「何行目の何の欄」）
const where = () =>
  page.evaluate(() => {
    const el = document.activeElement;
    const row = el?.closest("tr[data-line]");
    const rows = Array.from(document.querySelectorAll("tr[data-line]"));
    const label = el?.getAttribute("aria-label") ?? el?.getAttribute("placeholder") ?? el?.tagName;
    return row ? `${rows.indexOf(row) + 1}:${label}` : label;
  });

async function typeAndEnter(text) {
  if (text !== null) await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(text === "1" ? 700 : 150);
  return where();
}

try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  await page.goto(`${BASE_URL}/sales-vouchers`);
  await page.click('a:has-text("新規登録")');
  await page.waitForURL(/\/sales-vouchers\/new$/);
  await page.waitForSelector('input[aria-label="商品コード"]');
  log("新規登録 → cursor on customer", (await where()) === "コード入力 or F8で検索", await where());

  const steps = [];
  steps.push(await typeAndEnter("0006")); // → 1:商品コード
  steps.push(await typeAndEnter("1")); // → 1:商品名
  steps.push(await typeAndEnter("Enter順テスト品")); // → 1:単位
  steps.push(await typeAndEnter("本")); // → 1:数量
  await page.keyboard.press("Control+A");
  steps.push(await typeAndEnter("2")); // → 1:仕入単価
  steps.push(await typeAndEnter("500")); // → 1:売上単価
  steps.push(await typeAndEnter("800")); // → 1:備考1
  steps.push(await typeAndEnter("備考いち")); // → 1:備考2
  steps.push(await typeAndEnter("備考に")); // → 2:商品コード（行が増える）
  const expected = ["1:商品コード", "1:商品名", "1:単位", "1:数量", "1:仕入単価", "1:売上単価", "1:備考1", "1:備考2", "2:商品コード"];
  log("Enter order through the line, then next line", JSON.stringify(steps) === JSON.stringify(expected), JSON.stringify(steps));
  log("still on the new voucher screen (not saved by Enter)", page.url().endsWith("/sales-vouchers/new"));

  // 2行目も入れて、3行目（空）を出してから保存
  await typeAndEnter("1");
  await typeAndEnter("二行目の品");
  for (let i = 0; i < 3; i++) await typeAndEnter(null); // 単位・数量（1のまま）・仕入単価
  await typeAndEnter("300");
  await typeAndEnter(null);
  const at = await typeAndEnter(null); // 備考2 → 3:商品コード
  log("third (empty) line added", at === "3:商品コード" && (await page.locator("tr[data-line]").count()) === 3, at);

  await page.click('main button[type="submit"]:has-text("保存")');
  await page.waitForURL(/\/sales-vouchers\/new\?saved=\d+/, { timeout: 15000 });
  savedId = new URL(page.url()).searchParams.get("saved");
  const lines = (await db.query(`SELECT product_name, unit, quantity::int AS q, cost_price::int AS c, sale_price::int AS s, note, note2 FROM sales_voucher_lines WHERE voucher_id = $1 ORDER BY line_no`, [savedId])).rows;
  log(
    "saved 2 lines; the empty line is not registered",
    lines.length === 2 &&
      JSON.stringify(lines[0]) === JSON.stringify({ product_name: "Enter順テスト品", unit: "本", q: 2, c: 500, s: 800, note: "備考いち", note2: "備考に" }) &&
      lines[1].product_name === "二行目の品" && lines[1].s === 300,
    JSON.stringify(lines),
  );
} catch (e) {
  log("unexpected error", false, String(e));
} finally {
  if (savedId) await db.query(`DELETE FROM sales_vouchers WHERE id = $1`, [savedId]);
  await browser.close();
  await db.end();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
