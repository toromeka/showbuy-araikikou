// 売上伝票の入力画面の「見積書番号」＋「反映」の動作確認。
// - 見積書の明細（数量のある行）が明細に入り、得意先が空なら見積書の得意先が入る。最後に空の行が1つ残る
// - 見出し行・注記（数量の無い行）は入れない。納品書に印刷できない長さの品名は切り詰める（メッセージに件数）
// - 反映した後、続けて入力して保存できる
// - 得意先が違う場合は確認してから明細だけ反映する。見つからない番号はエラー。数字だけの番号は6桁に0を補って探す
// 得意先 0006・0007 が登録されていること。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_quotation_to_sales.mjs
// 作ったテスト用のデータは最後に削除する。

import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? env.match(/^DATABASE_URL="?([^"\n]+)"?/m)?.[1] });
await db.connect();

const PRODUCT = "T9P002";
const Q1 = "T92001";
const Q2 = "098765";
const LONG = "とても長い品名の手打ち商品ですが三十二文字を超えます"; // 全角26文字 = 半角52
const createdSales = [];
const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

async function cleanup() {
  if (createdSales.length) await db.query(`DELETE FROM sales_vouchers WHERE id = ANY($1::bigint[])`, [createdSales]);
  await db.query(`DELETE FROM quotations WHERE voucher_no IN ($1, $2)`, [Q1, Q2]);
  await db.query(`DELETE FROM products WHERE code = $1`, [PRODUCT]);
}

async function setup() {
  await cleanup();
  await db.query(`INSERT INTO products (code, name) VALUES ($1, '見積反映テスト商品')`, [PRODUCT]);
  const q = await db.query(
    `INSERT INTO quotations (voucher_no, customer_code, quotation_date, project_name1, is_hierarchical) VALUES ($1, '0006', '2026-12-01', 'テスト工事', true) RETURNING id`,
    [Q1],
  );
  const lines = [
    [1, 1, null, "■ 工事一式", null, null, null, null, null],
    [2, 0, PRODUCT, "見積反映テスト商品", "M10", "個", 3, 800, 1200],
    [3, 0, "1", LONG, null, "式", 1, null, 5000],
    [4, 0, null, "※納期は約2週間", null, null, null, null, null],
  ];
  for (const [no, level, code, name, spec, unit, qty, cost, price] of lines) {
    await db.query(
      `INSERT INTO quotation_lines (quotation_id, line_no, level, product_code, product_name, spec, unit, quantity, cost_price, quote_price) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [q.rows[0].id, no, level, code, name, spec, unit, qty, cost, price],
    );
  }
  const q2 = await db.query(`INSERT INTO quotations (voucher_no, customer_code, quotation_date) VALUES ($1, '0006', '2026-12-02') RETURNING id`, [Q2]);
  await db.query(`INSERT INTO quotation_lines (quotation_id, line_no, product_code, product_name, quantity, quote_price) VALUES ($1, 1, $2, '見積反映テスト商品', 2, 1500)`, [
    q2.rows[0].id,
    PRODUCT,
  ]);
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on("dialog", (d) => d.accept());
const lineRows = () => page.locator("table tbody tr");
const reflect = async (no) => {
  await page.fill('input[aria-label="見積書番号"]', no);
  await page.click('button:has-text("反映")');
  await page.waitForSelector("text=/を反映しました|見つかりません|明細がありません/", { timeout: 15000 });
};

try {
  await setup();
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  // 1. 得意先が空の新規伝票に反映
  await page.goto(`${BASE_URL}/sales-vouchers/new`);
  await page.waitForSelector('input[aria-label="見積書番号"]');
  await reflect(Q1);
  const msg = (await page.textContent("main")).replace(/\s+/g, "");
  log(
    "message: 2 lines, skipped 2, truncated 1",
    msg.includes(`見積書${Q1}（テスト工業株式会社・テスト工事）の明細2行を反映しました`) && msg.includes("数量の無い行2行は入れていません") && msg.includes("1か所は切り詰めました"),
    msg.match(/見積書T92001[^。]*。[^）]*）?/)?.[0],
  );
  log("customer filled from the quotation", (await page.inputValue('input[placeholder="コード入力 or F8で検索"]')) === "0006");
  const count = await lineRows().count();
  const v = async (i, label) => lineRows().nth(i).locator(`input[aria-label="${label}"]`).inputValue();
  const r0 = [await v(0, "商品コード"), await v(0, "商品名"), await v(0, "規格"), await lineRows().nth(0).locator('input[type="number"]').nth(0).inputValue(), await v(0, "売上単価")];
  const r1 = [await v(1, "商品コード"), await v(1, "商品名"), await v(1, "売上単価")];
  log("lines reflected (+1 empty line)", count === 3 && JSON.stringify(r0) === JSON.stringify([PRODUCT, "見積反映テスト商品", "M10", "3", "1200"]) && r1[0] === "1" && r1[2] === "5000" && (await v(2, "商品名")) === "", JSON.stringify({ count, r0, r1 }));
  log("long name truncated to 32 half-width", r1[1] === LONG.slice(0, 16), r1[1]);

  // 2. 続けて入力して保存
  await lineRows().nth(2).locator('input[aria-label="商品コード"]').fill("1");
  await lineRows().nth(2).locator('input[aria-label="商品名"]').fill("追加の手打ち品");
  await lineRows().nth(2).locator('input[aria-label="売上単価"]').fill("100");
  await page.click('main button[type="submit"]:has-text("保存")');
  await page.waitForURL(/\/sales-vouchers\/new\?saved=\d+/, { timeout: 15000 }).catch(async (e) => {
    throw new Error(`${e.message} / 画面のエラー: ${await page.locator("p.bg-red-50").allTextContents()}`);
  });
  // 新規保存後は次の伝票の入力画面（?saved=ID）に戻るので、保存した伝票の画面を開く
  await page.goto(page.url().replace(/\/new\?saved=(\d+).*$/, "/$1"));
  createdSales.push(page.url().split("/").pop());
  const saved = (await db.query(`SELECT sales_amount::int AS a, (SELECT count(*) FROM sales_voucher_lines WHERE voucher_id = $1)::int AS n FROM sales_vouchers WHERE id = $1`, [createdSales[0]])).rows[0];
  // 3×1200 + 1×5000 + 1×100
  log("saved with reflected + added lines", saved.a === 8700 && saved.n === 3, JSON.stringify(saved));

  // 3. 得意先が違う → 確認して明細だけ反映（得意先はそのまま）。番号は6桁に補う
  await page.goto(`${BASE_URL}/sales-vouchers/new`);
  await page.waitForSelector('input[aria-label="見積書番号"]');
  await page.fill('input[placeholder="コード入力 or F8で検索"]', "0007");
  await reflect("98765");
  log(
    "different customer: lines only, number padded",
    (await page.inputValue('input[placeholder="コード入力 or F8で検索"]')) === "0007" && (await v(0, "売上単価")) === "1500" && (await page.textContent("main")).includes(`見積書 ${Q2}`),
  );

  // 4. 見つからない番号
  await reflect("NOPE999");
  log("unknown number shows an error", (await page.textContent("main")).includes("見積書番号「NOPE999」の見積書が見つかりません"));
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
