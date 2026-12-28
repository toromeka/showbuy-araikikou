// 仕入先元帳（/supplier-ledger）の動作確認。
// - 一覧: 期間の仕入・消費税・支払・うち手形・残高・残高は仕入の何か月分（1.5か月分を超えると色）・無効の仕入先の表示
// - 明細: 締め日ごとの仕入・消費税・支払（振込/手形/現金/その他）・残高と、伝票の明細（締め日の行）
// 事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_supplier_ledger.mjs
// 作ったテスト用のデータは最後に削除する。

import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? env.match(/^DATABASE_URL="?([^"\n]+)"?/m)?.[1] });
await db.connect();

const A = "9821"; // 20日締め
const B = "9822"; // 月末締め・無効
const RANGE = "from=2026-09-01&to=2026-11-30";

const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

async function cleanup() {
  await db.query(`DELETE FROM payment_vouchers WHERE supplier_code IN ($1, $2)`, [A, B]);
  await db.query(`DELETE FROM purchase_vouchers WHERE supplier_code IN ($1, $2)`, [A, B]);
  await db.query(`DELETE FROM suppliers WHERE code IN ($1, $2)`, [A, B]);
}

async function setup() {
  await cleanup();
  await db.query(`INSERT INTO suppliers (code, name1, closing_day) VALUES ($1, '元帳テスト仕入先A', 20)`, [A]);
  await db.query(`INSERT INTO suppliers (code, name1, closing_day, is_active) VALUES ($1, '元帳テスト仕入先B', 31, false)`, [B]);
  const pur = [
    ["T94001", A, "2026-09-05", 100000],
    ["T94002", A, "2026-09-25", 50000],
    ["T94003", A, "2026-10-10", 80000],
    ["T94004", B, "2026-09-10", 200000],
  ];
  for (const [no, code, d, amt] of pur) {
    await db.query(
      `INSERT INTO purchase_vouchers (voucher_no, supplier_code, voucher_date, tax_rate, subtotal_amount, tax_amount, total_amount) VALUES ($1,$2,$3,10,$4,$5,$6)`,
      [no, code, d, amt, amt / 10, amt * 1.1],
    );
  }
  const v1 = await db.query(`INSERT INTO payment_vouchers (voucher_no, supplier_code, voucher_date, subtotal_amount) VALUES ('T94101', $1, '2026-10-15', 110000) RETURNING id`, [A]);
  await db.query(`INSERT INTO payment_voucher_lines (voucher_id, line_no, category, amount) VALUES ($1, 1, '振込', 110000)`, [v1.rows[0].id]);
  const v2 = await db.query(`INSERT INTO payment_vouchers (voucher_no, supplier_code, voucher_date, subtotal_amount) VALUES ('T94102', $1, '2026-11-15', 90000) RETURNING id`, [A]);
  await db.query(
    `INSERT INTO payment_voucher_lines (voucher_id, line_no, category, amount, note, bill_due_date) VALUES
       ($1, 1, '振込', 50000, NULL, NULL), ($1, 2, '手形', 38000, NULL, '2027-02-28'), ($1, 3, 'その他', 2000, '振込手数料', NULL)`,
    [v2.rows[0].id],
  );
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
const rowText = async (locator) => (await locator.textContent()).replace(/\s+/g, "");

try {
  await setup();
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  // 1. 一覧
  await page.goto(`${BASE_URL}/supplier-ledger?${RANGE}`);
  const rowA = await rowText(page.locator("tbody tr", { hasText: "元帳テスト仕入先A" }));
  // 仕入 230,000・税 23,000・支払 200,000・うち手形 38,000・残高 53,000・(110,000+143,000+0)/3 で 0.6か月分
  log("overview row A", rowA === `${A}元帳テスト仕入先A20日締め230,00023,000200,00038,00053,0000.6か月分2026/11/15`, rowA);
  const rowBLoc = page.locator("tbody tr", { hasText: "元帳テスト仕入先B" });
  const rowB = await rowText(rowBLoc);
  // 220,000 ÷ ((220,000+0+0)/3) = 3.0か月分 → 色が付く・無効の表示
  log(
    "overview row B (inactive, 3.0 months, highlighted)",
    rowB.includes("無効（仕入支払更新の対象外）") && rowB.includes("220,0003.0か月分なし") && (await rowBLoc.getAttribute("class")).includes("bg-amber-50"),
    rowB,
  );

  // 2. 明細
  await page.click(`a:has-text("${A} 元帳テスト仕入先A")`);
  await page.waitForURL(/supplier=9821/);
  const summary = page.locator("section").first().locator("tbody tr");
  const sums = [];
  for (let i = 0; i < (await summary.count()); i++) sums.push(await rowText(summary.nth(i)));
  const want = [
    "2026/09/20100,00010,0000110,000",
    "2026/10/20130,00013,000110,000110,000143,000",
    "2026/11/200050,00038,0002,00090,00053,000",
    "2026/11/30（途中）00053,000",
  ];
  log("detail: per closing date with payment kinds", JSON.stringify(sums) === JSON.stringify(want), JSON.stringify(sums));
  const body = (await page.textContent("main")).replace(/\s+/g, "");
  log(
    "detail: voucher rows with payment lines and closing rows",
    body.includes("支払T94102振込50,000、手形38,000・決済日2027/02/28、その他2,000（振込手数料）") && body.includes("2026/10/20締め消費税13,000130,000110,000143,000"),
  );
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
