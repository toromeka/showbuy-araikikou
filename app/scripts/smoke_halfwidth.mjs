// 全角で入力したコード・数字が半角になることの確認（日本語入力の確定をブラウザの開発者用機能で再現する）。
// - 得意先・仕入先・商品コード、見積書番号: 全角の英数字が半角になる（貼り付けも）
// - 数量・単価: 全角の数字に加え、日本語入力の「。」（小数点）・「−」（マイナス）も正しく入る（12。5 → 12.5）
// 得意先 0006・0007 が登録されていること。事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_halfwidth.mjs
// データは作らない（保存しない）。

import { chromium } from "playwright";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const cdp = await page.context().newCDPSession(page);

// 日本語入力で text を入力して確定する
async function ime(locator, text) {
  await locator.focus();
  await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await cdp.send("Input.insertText", { text });
  await page.waitForTimeout(300);
}

try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  // 売上伝票
  await page.goto(`${BASE_URL}/sales-vouchers/new`);
  const customer = page.locator('input[placeholder="コード入力 or F8で検索"]');
  await customer.waitFor();
  await ime(customer, "０００６");
  const cust = await customer.inputValue();
  log("customer code: full-width → half-width, customer found", cust === "0006" && (await page.locator("text=テスト工業株式会社").count()) > 0, cust);

  await customer.fill("");
  await customer.focus();
  await page.keyboard.insertText("０００７"); // 貼り付けと同じ（日本語入力を通さない）
  await page.waitForTimeout(300);
  log("customer code: pasted full-width → half-width", (await customer.inputValue()) === "0007", await customer.inputValue());

  const code = page.locator('input[aria-label="商品コード"]').first();
  await ime(code, "１");
  log("product code: full-width → half-width", (await code.inputValue()) === "1", await code.inputValue());
  await code.press("Enter");

  const row = page.locator("tbody tr").first();
  const qty = row.locator('input[type="number"]').first();
  await qty.fill("");
  await ime(qty, "１２");
  log("quantity: full-width digits", (await qty.inputValue()) === "12", await qty.inputValue());

  const price = page.locator('input[aria-label="売上単価"]').first();
  await ime(price, "１２。５");
  log("price: 「。」 typed as decimal point → 12.5", (await price.inputValue()) === "12.5", await price.inputValue());
  await price.fill("");
  await ime(price, "−５");
  log("price: 「−」 typed as minus → -5", (await price.inputValue()) === "-5", await price.inputValue());
  await price.fill("1");
  await ime(price, "。５");
  log("price: typed after an existing value (1 + 。５ → 1.5)", (await price.inputValue()) === "1.5", await price.inputValue());
  await price.fill("");
  await ime(price, "１，２００");
  log("price: thousands separator removed (1,200)", (await price.inputValue()) === "1200", await price.inputValue());

  const qno = page.locator('input[aria-label="見積書番号"]');
  await ime(qno, "Ｔ９２００１");
  log("quotation number: full-width → half-width", (await qno.inputValue()) === "T92001", await qno.inputValue());

  // 商品名は全角のまま
  const name = page.locator('input[aria-label="商品名"]').first();
  await ime(name, "ＳＵＳボルト１０");
  log("product name keeps full-width", (await name.inputValue()) === "ＳＵＳボルト１０", await name.inputValue());

  // 仕入伝票・入金伝票
  await page.goto(`${BASE_URL}/purchase-vouchers/new`);
  const supplier = page.locator('input[placeholder="コード入力 or F8で検索"]');
  await supplier.waitFor();
  await ime(supplier, "１２３");
  log("purchase: supplier code half-width", (await supplier.inputValue()) === "123", await supplier.inputValue());

  await page.goto(`${BASE_URL}/receipt-vouchers/new`);
  const amount = page.locator("main tbody tr").first().locator('input[type="number"]');
  await amount.waitFor();
  await ime(amount, "１０，０００");
  log("receipt: amount 10,000", (await amount.inputValue()) === "10000", await amount.inputValue());
} catch (e) {
  log("unexpected error", false, String(e));
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
