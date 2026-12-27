// 支払伝票のCSV取り込み（日計伝票取込の画面の「支払伝票のCSV」）の動作確認。
// - 旧システムの支払チェックリストの形式（1明細1行・Shift_JIS・見出し「備　考」に全角空白）を読める
// - 同じ伝票番号の行は1枚の伝票になり、手数料・値引・相殺は区分「その他」で備考に「振込手数料」「値引」「相殺」が入る
// - 同じCSVをもう一度取り込むと「取り込み済み」、金額を変えると「内容が違う」になる
// - 入金伝票・日計伝票の欄に支払伝票のCSVを選ぶとエラーになる
// - 仕入・支払の集計開始日（仕入支払更新の画面で設定）より前の日付の伝票は取り込まない
// 仕入先 1001 が登録されていること。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_payment_import.mjs
// 取り込んだテスト用の支払伝票は、最後に削除する。

import { chromium } from "playwright";
import iconv from "iconv-lite";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? env.match(/^DATABASE_URL="?([^"\n]+)"?/m)?.[1] });
await db.connect();

const SUPPLIER = "1001";
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arai-payment-"));
// 実データと重ならない伝票番号（9で始まる6桁）
const base = 900000 + (Date.now() % 90000);
const NO1 = String(base);
const NO2 = String(base + 1);

const HEADER = "伝票番号,仕入先コード,仕入先名,伝票日付,行番号,区分,支払金額,備　考,銀行名,手形決済日";
function writeCsv(name, lines) {
  const filePath = path.join(tmpDir, name);
  fs.writeFileSync(filePath, iconv.encode([HEADER, ...lines].join("\r\n") + "\r\n", "cp932"));
  return filePath;
}
const rows = (amount) => [
  `${NO1},${SUPPLIER},テスト仕入先,2026/12/15,1,振込,"${amount.toLocaleString()} ",,,`,
  `${NO1},${SUPPLIER},テスト仕入先,2026/12/15,3,値引,"1,234 ",,,`,
  `${NO1},${SUPPLIER},テスト仕入先,2026/12/15,2,手数料,330 ,,,`,
  `${NO1},${SUPPLIER},テスト仕入先,2026/12/15,4,その他,-1 ,調整分,,`,
  `${NO2},${SUPPLIER},テスト仕入先,2026/12/20,1,相殺,"42,163 ",12/21,,`,
];
const csvFirst = writeCsv("payment1.csv", rows(100000));
const csvChanged = writeCsv("payment2.csv", rows(200000));
const NO_OLD = String(base + 2);
const csvOld = writeCsv("payment3.csv", [`${NO_OLD},${SUPPLIER},テスト仕入先,2008/2/20,1,振込,"5,000 ",,,`, ...rows(100000)]);
const savedStart = (await db.query(`SELECT payment_start_date::text AS d FROM company_settings WHERE id = 1`)).rows[0]?.d ?? null;

const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage();
page.on("dialog", (d) => d.accept());

async function preview(slot, file) {
  await page.goto(`${BASE_URL}/daily-import`);
  await page.setInputFiles(`input[name="${slot}"]`, file);
  await page.click('button:has-text("内容を確認")');
  await page.waitForSelector("text=/取り込む内容|エラー（このままでは取り込めません）/", { timeout: 30000 });
  return (await page.textContent("main")).replace(/\s+/g, "");
}
// 画面の「支払伝票」の欄の数字
const paymentSide = (text) => text.slice(text.lastIndexOf("支払伝票取り込む伝票"));

try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  // 1. 欄の取り違え
  let text = await preview("receipt_file", csvFirst);
  log("payment CSV in the receipt slot is an error", text.includes("入金伝票の欄に、支払伝票のCSVが選ばれているようです"));
  text = await preview("file", csvFirst);
  log("payment CSV in the daily slot is an error", text.includes("日計伝票の欄に、支払伝票のCSVが選ばれているようです"));

  // 2. 確認 → 取り込み
  text = await preview("payment_file", csvFirst);
  log("preview: 2 payments, 5 lines", paymentSide(text).startsWith("支払伝票取り込む伝票2件（明細5行）"), paymentSide(text).slice(0, 40));
  await page.click('button:has-text("この内容で取り込む")');
  await page.waitForSelector("text=取り込みが完了しました", { timeout: 30000 });

  const got = (
    await db.query(
      `SELECT v.voucher_no, v.supplier_code, v.voucher_date::text AS d, v.subtotal_amount::int AS total, l.line_no, l.category, l.amount::int AS amount, l.note
         FROM payment_vouchers v JOIN payment_voucher_lines l ON l.voucher_id = v.id
        WHERE v.voucher_no IN ($1, $2) ORDER BY v.voucher_no, l.line_no`,
      [NO1, NO2],
    )
  ).rows.map((r) => `${r.voucher_no}|${r.supplier_code}|${r.d}|${r.total}|${r.line_no}|${r.category}|${r.amount}|${r.note ?? ""}`);
  // 伝票の金額は明細の合計（100000 + 330 + 1234 - 1 = 101563）。明細は行番号の順
  const want = [
    `${NO1}|${SUPPLIER}|2026-12-15|101563|1|振込|100000|`,
    `${NO1}|${SUPPLIER}|2026-12-15|101563|2|その他|330|振込手数料`,
    `${NO1}|${SUPPLIER}|2026-12-15|101563|3|その他|1234|値引`,
    `${NO1}|${SUPPLIER}|2026-12-15|101563|4|その他|-1|調整分`,
    `${NO2}|${SUPPLIER}|2026-12-20|42163|1|その他|42163|相殺 12/21`,
  ];
  log("payment vouchers inserted correctly (line order, categories, notes)", JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));

  // 3. 同じCSVをもう一度 → 取り込み済み
  text = await preview("payment_file", csvFirst);
  log("same CSV again: all already imported", paymentSide(text).includes("取り込む伝票0件") && paymentSide(text).includes("取り込み済み2件"));

  // 4. 金額を変えたCSV → 内容が違う
  text = await preview("payment_file", csvChanged);
  log("changed amount: conflict listed", paymentSide(text).includes("内容が違う1件") && text.includes(`${NO1}:金額`));

  // 5. 支払伝票の一覧に出る
  await page.goto(`${BASE_URL}/payment-vouchers?q=${NO1}`);
  log("imported payment shows in the list", (await page.textContent("main")).includes(NO1));

  // 6. 集計開始日を画面で設定 → それより前の日付の伝票は取り込まない
  await page.goto(`${BASE_URL}/payment-closings/new`);
  await page.fill('input[aria-label="仕入・支払の集計開始日"]', "2025-10-01");
  await page.click('section:has-text("仕入・支払の集計開始日") button:has-text("保存")');
  await page.waitForSelector("text=保存しました。", { timeout: 15000 });
  const saved = (await db.query(`SELECT payment_start_date::text AS d FROM company_settings WHERE id = 1`)).rows[0]?.d;
  log("start date saved from the payment closing page", saved === "2025-10-01", String(saved));
  text = await preview("payment_file", csvOld);
  log(
    "voucher before the start date is skipped with a warning",
    text.includes("より前の日付の支払伝票1件は、旧残高の調整分として取り込みません") && text.includes(NO_OLD) && paymentSide(text).includes("取り込み済み2件"),
    paymentSide(text).slice(0, 60),
  );
} catch (e) {
  log("unexpected error", false, String(e));
} finally {
  await db.query(`DELETE FROM payment_vouchers WHERE voucher_no IN ($1, $2, $3)`, [NO1, NO2, NO_OLD]);
  await db.query(`UPDATE company_settings SET payment_start_date = $1 WHERE id = 1`, [savedStart]);
  await browser.close();
  await db.end();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
