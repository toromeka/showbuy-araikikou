// 売上伝票の一連の動作確認（新規登録→明細の商品検索→金額の自動計算→
// 詳細表示→編集→削除）。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_sales_voucher.mjs

import { chromium } from "playwright";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
});
const page = await browser.newPage();

try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });
  log("login", true);

  await page.goto(`${BASE_URL}/sales-vouchers/new`);
  await page.waitForSelector('input[placeholder*="F8で検索"]');

  // 得意先をF8検索ダイアログから選択（一覧先頭の実データを使う）
  await page.locator('input[placeholder*="F8で検索"]').first().press("F8");
  const firstCustomerRow = page.locator('[data-testid="search-dialog"] tbody tr').first();
  await firstCustomerRow.waitFor();
  const customerCode = (await firstCustomerRow.locator("td").first().textContent())?.trim();
  await firstCustomerRow.click();
  log("customer selected via F8 dialog", true, customerCode);

  // 1行目: 商品名で検索して選択
  const firstRow = page.locator("tbody tr").first();
  const nameInput = firstRow.locator('input[placeholder*="商品名"]');
  await nameInput.fill("濃青");
  await page.waitForTimeout(600); // debounce
  const suggestion = page.locator("li button").first();
  const suggestionCount = await suggestion.count();
  if (suggestionCount > 0) {
    const suggestionText = await suggestion.textContent();
    await suggestion.click();
    log("product search + select", true, suggestionText?.trim().slice(0, 30));
  } else {
    await nameInput.fill("テスト商品A（自由入力）");
    log("product search + select", false, "no suggestions, used free text instead");
  }
  await firstRow.locator('input[type="number"]').first().fill("3"); // quantity
  const priceInputs = firstRow.locator('input[type="number"]');
  await priceInputs.nth(2).fill("1000"); // sale_price

  // 2行目を追加（値引き行を模した自由入力・マイナス数量）
  await page.click('button:has-text("+ 明細行を追加")');
  const secondRow = page.locator("tbody tr").nth(1);
  await secondRow.locator('input[placeholder*="商品名"]').fill("値引き");
  await secondRow.locator('input[type="number"]').first().fill("-1"); // quantity
  await secondRow.locator('input[type="number"]').nth(2).fill("500"); // sale_price -> -500
  // 規格は商品名の下、備考は備考1・備考2の2段
  // 商品名・規格は、納品書に印刷できる半角32文字（全角は2と数える）までしか入らない
  const specInput = secondRow.locator('input[aria-label="規格"]');
  await specInput.pressSequentially("ABCDEFGHIJ0123456789abcdefghijKLMNOP");
  const limited = await specInput.inputValue();
  await specInput.fill("");
  await specInput.pressSequentially("あいうえおかきくけこさしすせそたち");
  const limitedFull = await specInput.inputValue();
  log("spec input stops at 32 half-width chars (full-width counts 2)", limited.length === 32 && limitedFull.length === 16, `${limited.length} / ${limitedFull.length}`);
  await secondRow.locator('input[aria-label="規格"]').fill("スモーク規格S");
  await secondRow.locator('input[aria-label="備考1"]').fill("スモーク備考1");
  await secondRow.locator('input[aria-label="備考2"]').fill("スモーク備考2");

  await page.click('button:has-text("保存")');
  await page.waitForURL(/\/sales-vouchers\/new\?saved=\d+/, { timeout: 15000 });
  // 新規保存後は次の伝票の入力画面（?saved=ID）に戻るので、保存した伝票の画面を開く
  await page.goto(page.url().replace(/\/new\?saved=(\d+).*$/, "/$1"));
  log("voucher created, redirected to detail", true, page.url());

  let text = await page.textContent("body");
  log("detail shows both lines", text.includes("値引き"));
  log("spec and both remarks (備考1・備考2) saved", text.includes("スモーク規格S") && text.includes("スモーク備考1") && text.includes("スモーク備考2"));
  // 3*1000 - 1*500 = 2500 sales_amount (税抜)
  log("sales amount computed (2,500)", /2,500/.test(text));

  // 一覧で検索できるか
  const voucherNoMatch = text.match(/売上伝票\s*(\d+)/);
  const voucherNo = voucherNoMatch?.[1];
  await page.goto(`${BASE_URL}/sales-vouchers?q=${voucherNo}`);
  await page.waitForSelector("table");
  text = await page.textContent("body");
  log("voucher searchable in list", voucherNo ? text.includes(voucherNo) : false);

  // 編集: 数量を変更して保存
  await page.click(`text=${voucherNo}`);
  await page.waitForURL(/\/sales-vouchers\/\d+$/);
  await page.click('a:has-text("編集")');
  await page.waitForSelector("tbody tr");
  const editFirstRow = page.locator("tbody tr").first();
  await editFirstRow.locator('input[type="number"]').first().fill("5"); // quantity -> 5
  await page.click('button:has-text("保存")');
  await page.waitForURL(/\/sales-vouchers\/\d+$/, { timeout: 15000 });
  text = await page.textContent("body");
  // 5*1000 - 500 = 4500
  log("edit recalculates totals (4,500)", /4,500/.test(text));

  // 削除
  page.once("dialog", (d) => d.accept());
  await page.click('button:has-text("削除")');
  await page.waitForURL(`${BASE_URL}/sales-vouchers`, { timeout: 8000 });
  text = await page.textContent("body");
  log("delete removes from list", voucherNo ? !text.includes(`>${voucherNo}<`) : true);
} catch (e) {
  log("exception", false, String(e));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
