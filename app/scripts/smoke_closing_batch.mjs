// 請求更新・仕入支払更新の「まとめて実行」の動作確認。
// - テスト用の仕入先・得意先（締日15日・20日・月末）と、2025年10月〜2026年1月の伝票を作る
// - まとめて実行のプレビューでは何も締めない
// - まとめて実行の結果（締め日ごとの実績）が、同じ締め日を1回ずつ新規実行の画面で締めた結果と同じになる
// - 同じ範囲をもう一度まとめて実行すると「締める〜がありません」になる
// - 仕入・支払の集計開始日より前の支払伝票（旧残高を合わせるための伝票）は、仕入支払更新の支払額に入らない
// - データ移行で支払更新済みにした仕入伝票（仕入支払更新の実績が無い）を「未払に戻す」で戻せる（集計開始日より前はそのまま）
// 事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_closing_batch.mjs
// 作ったテスト用のデータと締め処理は、最後に削除する。

import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const env = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? env.match(/^DATABASE_URL="?([^"\n]+)"?/m)?.[1] });
await db.connect();

const CODES = ["9801", "9802", "9803"];
const DAYS = [15, 20, null]; // null は既定の締日（月末）
const FROM = "2025-10";
const TO = "2026-01";

const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

const KINDS = {
  payment: {
    name: "仕入支払更新",
    path: "/payment-closings",
    closings: "payment_closings",
    records: "payment_records",
    partnerCol: "supplier_code",
    cols: "previous_balance, purchase_amount, tax_amount, payment_amount, payable_amount",
    vouchers: "purchase_vouchers",
    flag: "is_settled",
    none: "締める仕入先がありません",
  },
  billing: {
    name: "請求更新",
    path: "/billing-closings",
    closings: "billing_closings",
    records: "billing_records",
    partnerCol: "customer_code",
    cols: "previous_balance, sales_amount, tax_amount, receipt_amount, billed_amount",
    vouchers: "sales_vouchers",
    flag: "is_billed",
    none: "締める得意先がありません",
  },
};

async function cleanup() {
  for (const k of Object.values(KINDS)) {
    const ids = (await db.query(`SELECT DISTINCT closing_id FROM ${k.records} WHERE ${k.partnerCol} = ANY($1)`, [CODES])).rows.map((r) => r.closing_id);
    await db.query(`DELETE FROM ${k.records} WHERE closing_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM ${k.closings} WHERE id = ANY($1)`, [ids]);
  }
  await db.query(`DELETE FROM payment_vouchers WHERE supplier_code = ANY($1)`, [CODES]);
  await db.query(`DELETE FROM purchase_vouchers WHERE supplier_code = ANY($1)`, [CODES]);
  await db.query(`DELETE FROM suppliers WHERE code = ANY($1)`, [CODES]);
  await db.query(`DELETE FROM sales_vouchers WHERE customer_code = ANY($1)`, [CODES]);
  await db.query(`DELETE FROM customers WHERE code = ANY($1)`, [CODES]);
}

async function setup() {
  await cleanup();
  const dates = ["2025-10-05", "2025-10-18", "2025-10-28", "2025-11-10", "2025-11-16", "2025-11-30", "2025-12-14", "2025-12-21", "2026-01-15", "2026-01-31"];
  for (const [i, code] of CODES.entries()) {
    await db.query(`INSERT INTO suppliers (code, name1, closing_day, opening_balance) VALUES ($1, $2, $3, $4)`, [code, `まとめテスト仕入先${i}`, DAYS[i], i * 10000]);
    await db.query(`INSERT INTO customers (code, name1, closing_day) VALUES ($1, $2, $3)`, [code, `まとめテスト得意先${i}`, DAYS[i]]);
    for (const [j, d] of dates.entries()) {
      const amount = 1000 * (j + 1) + 137 * i;
      const no = `T98${i}${String(j).padStart(3, "0")}`;
      await db.query(
        `INSERT INTO purchase_vouchers (voucher_no, supplier_code, voucher_date, tax_rate, subtotal_amount, tax_amount, total_amount) VALUES ($1,$2,$3,10,$4,$5,$6)`,
        [no, code, d, amount, Math.floor(amount / 10), amount + Math.floor(amount / 10)],
      );
      await db.query(
        `INSERT INTO sales_vouchers (voucher_no, customer_code, voucher_date, tax_rate, sales_amount, tax_amount) VALUES ($1,$2,$3,10,$4,$5)`,
        [no, code, d, amount, Math.floor(amount / 10)],
      );
      if (j === 0) {
        // 旧残高を合わせるための古い日付の支払伝票（集計開始日 2025-10-01 より前なので支払額に入らない）
        await db.query(`INSERT INTO payment_vouchers (voucher_no, supplier_code, voucher_date, subtotal_amount) VALUES ($1,$2,$3,$4)`, [
          `T97${i}000`,
          code,
          i === 0 ? "2008-02-20" : "2025-08-20",
          i === 0 ? 99999 : -30000,
        ]);
      }
      if (j % 3 === 1) {
        await db.query(
          `INSERT INTO payment_vouchers (voucher_no, supplier_code, voucher_date, subtotal_amount) VALUES ($1,$2,$3,$4)`,
          [no, code, d, 500 + j],
        );
      }
    }
  }
}

async function records(k) {
  return (
    await db.query(
      `SELECT r.${k.partnerCol} AS p, r.period_from::text AS f, r.period_to::text AS t, ${k.cols
        .split(", ")
        .map((c) => `r.${c}::bigint AS ${c}`)
        .join(", ")}
         FROM ${k.records} r JOIN ${k.closings} c ON c.id = r.closing_id
        WHERE NOT c.is_reversed AND r.${k.partnerCol} = ANY($1) ORDER BY r.${k.partnerCol}, r.period_to`,
      [CODES],
    )
  ).rows.map((r) => Object.values(r).join("|"));
}

// 締め処理を取り消したのと同じ状態に戻す（テスト用の締め処理を消し、伝票を未請求・未払に戻す）
async function undo(k) {
  const ids = (await db.query(`SELECT DISTINCT closing_id FROM ${k.records} WHERE ${k.partnerCol} = ANY($1)`, [CODES])).rows.map((r) => r.closing_id);
  await db.query(`DELETE FROM ${k.records} WHERE closing_id = ANY($1)`, [ids]);
  await db.query(`DELETE FROM ${k.closings} WHERE id = ANY($1)`, [ids]);
  const col = k.vouchers === "sales_vouchers" ? "customer_code" : "supplier_code";
  await db.query(`UPDATE ${k.vouchers} SET ${k.flag} = false WHERE ${col} = ANY($1)`, [CODES]);
}

const savedStart = (await db.query(`SELECT payment_start_date::text AS d FROM company_settings WHERE id = 1`)).rows[0]?.d ?? null;
await db.query(`UPDATE company_settings SET payment_start_date = '2025-10-01' WHERE id = 1`);

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
page.on("dialog", (d) => d.accept());

try {
  await setup();
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  // 0. データ移行で「支払更新済み」にした仕入伝票（仕入支払更新の実績が無い）を、画面の「未払に戻す」で戻す。
  //    集計開始日（2025-10-01）より前の伝票は支払更新済みのまま
  await db.query(`UPDATE purchase_vouchers SET is_settled = true WHERE supplier_code = ANY($1) AND voucher_date <= '2025-11-30'`, [CODES]);
  await db.query(
    `INSERT INTO purchase_vouchers (voucher_no, supplier_code, voucher_date, tax_rate, subtotal_amount, tax_amount, total_amount, is_settled) VALUES ('T96000', $1, '2025-09-01', 10, 7777, 777, 8554, true)`,
    [CODES[0]],
  );
  await page.goto(`${BASE_URL}${KINDS.payment.path}/new`);
  const warn = (await page.textContent("main")).replace(/\s+/g, "");
  log("orphan settled purchases are reported", warn.includes("仕入支払更新の履歴が無いのに「支払更新済み」になっている仕入伝票が18件"), warn.match(/仕入支払更新の履歴が無いのに[^。]*/)?.[0]);
  await page.click('button:has-text("未払に戻す")');
  await page.waitForSelector("text=18件の仕入伝票を未払に戻しました。", { timeout: 15000 });
  const settled = (
    await db.query(`SELECT voucher_no FROM purchase_vouchers WHERE supplier_code = ANY($1) AND is_settled ORDER BY 1`, [CODES])
  ).rows.map((r) => r.voucher_no);
  log("unsettled except vouchers before the start date", JSON.stringify(settled) === JSON.stringify(["T96000"]), JSON.stringify(settled));
  await db.query(`DELETE FROM purchase_vouchers WHERE voucher_no = 'T96000'`);

  for (const [kind, k] of Object.entries(KINDS)) {
    const batch = page.locator("section", { hasText: "まとめて実行（複数の月を" });
    const openBatch = async () => {
      await page.goto(`${BASE_URL}${k.path}/new`);
      await batch.locator("select").selectOption("all");
      await batch.locator('input[type="month"]').nth(0).fill(FROM);
      await batch.locator('input[type="month"]').nth(1).fill(TO);
      await batch.locator('button:has-text("プレビュー")').click();
      await page.waitForSelector(`text=/回分の${k.name}を行います|${k.none}|締める.+がありません/`, { timeout: 120000 });
    };

    // 1. プレビュー（何も締めない）
    await openBatch();
    const previewText = (await batch.textContent()).replace(/\s+/g, "");
    // 締日15・20・月末 × 4か月 = 12回
    log(`${kind}: preview shows 12 closings`, previewText.includes(`12回分の${k.name}を行います`), previewText.slice(0, 200));
    log(`${kind}: preview does not close anything`, (await records(k)).length === 0);

    // 2. まとめて実行
    await batch.locator('button:has-text("この内容でまとめて実行する")').click();
    await page.waitForSelector(`text=回分の${k.name}を実行しました`, { timeout: 120000 });
    const batchRecords = await records(k);
    // 各テスト用取引先 × 4か月
    log(`${kind}: batch created 4 records per partner`, batchRecords.length === 12, String(batchRecords.length));
    const closingCount = Number(
      (await db.query(`SELECT count(DISTINCT closing_id) FROM ${k.records} WHERE ${k.partnerCol} = ANY($1)`, [CODES])).rows[0].count,
    );
    log(`${kind}: one closing per closing date`, closingCount === 12, String(closingCount));
    if (kind === "payment") {
      const first = batchRecords.filter((r) => r.split("|")[1] === "");
      // 最初の締めの支払額（6列目）に、集計開始日より前の支払伝票（99999・-30000）が入っていない
      log("payment: vouchers before the start date are not counted", first.length === 3 && first.every((r) => !["99999", "-30000", "-29499"].includes(r.split("|")[6])), JSON.stringify(first));
    }

    // 3. 同じ範囲をもう一度 → 締めるものが無い
    await openBatch();
    await batch.locator('button:has-text("この内容でまとめて実行する")').count().then(async (n) => {
      log(`${kind}: second run has nothing to close`, n === 0 && (await batch.textContent()).includes(k.none.replace("締める", "締める")), String(n));
    });

    // 4. 取り消して、新規実行の画面で1回ずつ締める
    await undo(k);
    const steps = [];
    for (const ym of ["2025-10", "2025-11", "2025-12", "2026-01"]) {
      const [y, m] = ym.split("-").map(Number);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      for (const day of [15, 20, 31]) steps.push({ day, date: `${ym}-${String(Math.min(day, last)).padStart(2, "0")}` });
    }
    steps.sort((a, b) => (a.date === b.date ? a.day - b.day : a.date < b.date ? -1 : 1));
    for (const s of steps) {
      await page.goto(`${BASE_URL}${k.path}/new`);
      const form = page.locator("form", { hasText: "基準日" });
      await form.locator("select").selectOption(String(s.day));
      await form.locator('input[type="date"]').fill(s.date);
      await form.locator('button:has-text("プレビュー")').click();
      await page.waitForSelector("text=/プレビュー結果/", { timeout: 60000 });
      const exec = page.locator(`button:has-text("この内容で${k.name}を実行する")`);
      if ((await exec.count()) === 0) continue;
      await exec.click();
      await page.waitForURL(new RegExp(`${k.path}/\\d+$`), { timeout: 60000 });
    }
    const singleRecords = await records(k);
    log(`${kind}: batch result equals month-by-month result`, JSON.stringify(batchRecords) === JSON.stringify(singleRecords), JSON.stringify({ batchRecords, singleRecords }).slice(0, 600));
    await undo(k);
  }
} catch (e) {
  log("unexpected error", false, String(e));
} finally {
  await cleanup();
  await db.query(`UPDATE company_settings SET payment_start_date = $1 WHERE id = 1`, [savedStart]);
  await browser.close();
  await db.end();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
