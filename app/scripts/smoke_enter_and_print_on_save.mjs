// 伝票の入力画面のEnterと「保存と同時に印刷」の動作確認。
// - 売上伝票・入金伝票で、入力欄でEnterを押しても保存されず、次の欄へ移る
// - 新規に保存すると、すぐ次の伝票の入力画面に戻る（保存した伝票のお知らせ・伝票日付の引き継ぎ・得意先の欄にカーソル）
// - 売上伝票の「伝票発行」にチェックを付けて保存すると、納品書の印刷が依頼され、お知らせに状況が出る
// - チェックはこのブラウザに覚えられ、外して保存すれば印刷は依頼されない
// - 見積書の「保存と同時に見積書を印刷」も同じ
// 得意先 0006 が登録されていること。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_enter_and_print_on_save.mjs
// 作ったテスト用のデータ（伝票・見積書・印刷の依頼）は最後に削除する。

import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? env.match(/^DATABASE_URL="?([^"\n]+)"?/m)?.[1] });
await db.connect();

const QNO = "T91001";
const salesIds = [];
const quotationIds = [];
const receiptIds = [];
const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}
const count = async (sql, params = []) => Number((await db.query(sql, params)).rows[0].n);

const startedAt = new Date();
async function cleanup() {
  await db.query(`DELETE FROM print_jobs WHERE created_at >= $1 AND target_id = ANY($2::text[])`, [startedAt, [...salesIds, ...quotationIds]]);
  if (salesIds.length) await db.query(`DELETE FROM sales_vouchers WHERE id = ANY($1::bigint[])`, [salesIds]);
  if (receiptIds.length) await db.query(`DELETE FROM receipt_vouchers WHERE id = ANY($1::bigint[])`, [receiptIds]);
  await db.query(`DELETE FROM quotations WHERE voucher_no = $1`, [QNO]);
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const checkbox = (label) => page.locator("label", { hasText: label }).locator('input[type="checkbox"]');
const save = () => page.click('main button[type="submit"]:has-text("保存")');

async function fillSales(name) {
  await page.goto(`${BASE_URL}/sales-vouchers/new`);
  await page.waitForSelector('input[aria-label="商品コード"]');
  await page.fill('input[placeholder="コード入力 or F8で検索"]', "0006");
  await page.locator('input[aria-label="商品コード"]').first().fill("1");
  await page.locator('input[aria-label="商品コード"]').first().press("Enter");
  await page.locator('input[aria-label="商品名"]').first().fill(name);
  await page.locator('input[aria-label="売上単価"]').first().fill("1000");
}

try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  // 1. 売上伝票: Enterでは保存されず、次の欄へ移る
  const before = await count(`SELECT count(*) AS n FROM sales_vouchers`);
  await fillSales("Enterテスト品");
  await page.locator('input[aria-label="売上単価"]').first().press("Enter");
  await page.waitForTimeout(1500);
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  log(
    "sales: Enter does not save, moves to next field",
    page.url().endsWith("/sales-vouchers/new") && (await count(`SELECT count(*) AS n FROM sales_vouchers`)) === before && focused === "備考1",
    `focus=${focused}`,
  );
  await page.fill('input[placeholder="コード入力 or F8で検索"]', "0006");
  await page.locator('input[placeholder="コード入力 or F8で検索"]').press("Enter");
  await page.waitForTimeout(800);
  log("sales: Enter in customer code does not save", page.url().endsWith("/sales-vouchers/new"));

  // 2. 入金伝票: Enterでは保存されない
  await page.goto(`${BASE_URL}/receipt-vouchers/new`);
  await page.fill('input[placeholder="コード入力 or F8で検索"]', "0006");
  const nums = page.locator('main input[type="number"]');
  await nums.first().fill("1234");
  const receiptsBefore = await count(`SELECT count(*) AS n FROM receipt_vouchers`);
  await nums.first().press("Enter");
  await page.waitForTimeout(1500);
  log("receipt: Enter does not save", page.url().endsWith("/receipt-vouchers/new") && (await count(`SELECT count(*) AS n FROM receipt_vouchers`)) === receiptsBefore);

  // 3. 売上伝票: 伝票発行にチェック → 保存と同時に納品書の印刷を依頼し、すぐ次の伝票の入力画面へ
  await fillSales("印刷テスト品");
  await page.fill('input[type="date"]', "2026-12-20");
  const box = checkbox("伝票発行");
  log("sales: print checkbox off by default", !(await box.isChecked()));
  await box.check();
  await save();
  await page.waitForURL(/\/sales-vouchers\/new\?saved=\d+.*print_job=\d+/, { timeout: 15000 });
  const sid = new URL(page.url()).searchParams.get("saved");
  salesIds.push(sid);
  const jobs = await count(`SELECT count(*) AS n FROM print_jobs WHERE doc_type = 'delivery_note' AND target_id = $1`, [sid]);
  const notice = page.locator('[data-testid="saved-notice"]');
  await notice.locator("text=/印刷待ち|印刷を依頼しました|印刷中です|印刷しました/").waitFor({ timeout: 8000 });
  log("sales: saved with print job, notice shows print status", jobs === 1, `jobs=${jobs}`);
  const vno = (await db.query(`SELECT voucher_no FROM sales_vouchers WHERE id = $1`, [sid])).rows[0].voucher_no;
  log("next voucher: notice shows the saved voucher", (await notice.textContent()).includes(`売上伝票 ${vno}`) && (await notice.locator('a:has-text("保存した伝票を開く")').getAttribute("href")) === `/sales-vouchers/${sid}`);
  const focusedPh = await page.evaluate(() => document.activeElement?.getAttribute("placeholder"));
  log(
    "next voucher: empty form, same date, cursor on customer",
    (await page.inputValue('input[placeholder="コード入力 or F8で検索"]')) === "" &&
      (await page.locator('input[aria-label="商品名"]').first().inputValue()) === "" &&
      (await page.inputValue('input[type="date"]')) === "2026-12-20" &&
      focusedPh === "コード入力 or F8で検索",
    `focus=${focusedPh}`,
  );

  // 4. チェックは覚えている。外して保存すれば印刷しない
  await fillSales("印刷なしテスト品");
  log("sales: checkbox remembered", await checkbox("伝票発行").isChecked());
  await checkbox("伝票発行").uncheck();
  await save();
  await page.waitForURL(/\/sales-vouchers\/new\?saved=\d+/, { timeout: 15000 });
  const sid2 = new URL(page.url()).searchParams.get("saved");
  salesIds.push(sid2);
  log("sales: unchecked → no print job", (await count(`SELECT count(*) AS n FROM print_jobs WHERE target_id = $1`, [sid2])) === 0 && !page.url().includes("print_job"));

  // 4b. 入金伝票も保存したら次の伝票の入力画面へ
  await page.goto(`${BASE_URL}/receipt-vouchers/new`);
  await page.fill('input[placeholder="コード入力 or F8で検索"]', "0006");
  await page.locator('main tbody tr').first().locator('input[type="number"]').fill("777");
  await save();
  await page.waitForURL(/\/receipt-vouchers\/new\?saved=\d+/, { timeout: 15000 });
  const rid = new URL(page.url()).searchParams.get("saved");
  receiptIds.push(rid);
  log("receipt: saved → next voucher screen with notice", (await page.locator('[data-testid="saved-notice"]').textContent()).includes("入金伝票"));

  // 5. 見積書: 編集して保存と同時に印刷
  const q = await db.query(`INSERT INTO quotations (voucher_no, customer_code, quotation_date) VALUES ($1, '0006', '2026-12-01') RETURNING id`, [QNO]);
  const qid = q.rows[0].id;
  quotationIds.push(String(qid));
  await db.query(`INSERT INTO quotation_lines (quotation_id, line_no, product_code, product_name, quantity, quote_price) VALUES ($1, 1, '1', '見積印刷テスト', 1, 500)`, [qid]);
  await page.goto(`${BASE_URL}/quotations/${qid}/edit`);
  await checkbox("見積書を印刷").check();
  await save();
  await page.waitForURL(/\/quotations\/\d+\?print_job=\d+/, { timeout: 15000 });
  log("quotation: saved with print job", (await count(`SELECT count(*) AS n FROM print_jobs WHERE doc_type = 'quotation' AND target_id = $1`, [String(qid)])) === 1);
} catch (e) {
  log("unexpected error", false, String(e));
} finally {
  // ブラウザに覚えたチェックを戻す
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("print-on-save:")).forEach((k) => localStorage.removeItem(k))).catch(() => {});
  await cleanup();
  await browser.close();
  await db.end();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
