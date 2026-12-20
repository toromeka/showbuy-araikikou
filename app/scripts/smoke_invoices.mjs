// 請求書発行（/invoices）の動作確認。
// - 得意先を選ぶと締日（請求先の締日）がわかり、その月の請求書が表示される（子の得意先は請求先の請求書）
// - まだ請求更新していない月は「仮の請求書」、請求更新済みの月は確定した請求書になる
// - 別の日付で締めた期間に入る月は、その請求書を案内する
// - プレビュー（PDF）と印刷の依頼ができる
// - 前月・翌月のボタンで月を切り替えられる
// 次のデータが登録されていること（どれもまだ請求更新していない状態）:
//   得意先 0006 テスト工業株式会社（20日締め）、0007（請求先 0006）
//   売上 2026/10/15 0006 10,000（税1,000）、2026/11/10 0006 20,000（税2,000）、2026/12/05 0007 30,000（税3,000）、2026/12/25 0006 5,000（税500）
//   入金 2026/11/30 0006 11,000
// テストの途中で 20日締め・基準日 2026/11/20 の請求更新を実行し、最後に取り消す。印刷の依頼も最後に取り消す。
// 事前に `npm run dev` でアプリを起動しておいてください。
//   node scripts/smoke_invoices.mjs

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
page.on("dialog", (d) => d.accept());
const section = () => page.locator('section[aria-label="請求書"]');
const sectionText = async () => (await section().textContent()).replace(/\s+/g, "");

let closingUrl = null;
let printed = false;
try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });
  log("menu has 請求書発行", (await page.locator("nav >> text=請求書発行").count()) >= 1);

  // 1. 子の得意先を選ぶ → 請求先の締日が表示され、請求先の請求書になる（2026年12月・請求更新前）
  await page.goto(`${BASE_URL}/invoices?month=2026-12`);
  await page.fill('input[name="customer"]', "0007");
  await page.waitForURL(/customer=0007&month=2026-12/, { timeout: 15000 });
  await section().waitFor();
  const info = (await page.getByTestId("customer-info").textContent()).replace(/\s+/g, "");
  log("closing group shown after choosing customer", info.includes("締日:20日締め") && info.includes("請求先:0006"), info);
  let text = await sectionText();
  log("child customer shows the billing root's invoice", text.includes("0006テスト工業株式会社様") && text.includes("まとめて請求"));
  log("closing date of the month", text.includes("締め日2026/12/20"));
  // 前回締め無し: 売上 10,000+20,000+30,000（12/25 は締め日後）、税 6,000、入金 11,000 → 55,000
  log(
    "draft invoice before billing closing",
    text.includes("請求更新前（仮の請求書）") && text.includes("60,000") && text.includes("6,000") && text.includes("11,000") && text.includes("55,000"),
    text.slice(0, 300),
  );

  // 2. プレビュー（PDF）
  const href = await section().locator('a:has-text("プレビュー")').getAttribute("href");
  const pdfRes = await page.request.get(`${BASE_URL}${href}`);
  log("draft preview returns a PDF", pdfRes.status() === 200 && (pdfRes.headers()["content-type"] ?? "").includes("application/pdf"), href);

  // 3. 印刷の依頼
  await section().locator('button:has-text("印刷する")').click();
  await page.waitForSelector("text=/印刷待ち|印刷を依頼しました/", { timeout: 10000 });
  printed = true;
  await page.goto(`${BASE_URL}/print-jobs`);
  log("print job registered as draft invoice", (await page.locator("tbody tr", { hasText: "請求書（仮） 2026-12-20締（テスト工業株式会社）" }).count()) >= 1);

  // 4. 20日締め・基準日 2026/11/20 で請求更新
  await page.goto(`${BASE_URL}/billing-closings/new`);
  await page.selectOption("select", "20");
  await page.fill('input[type="date"]', "2026-11-20");
  await page.click('button:has-text("プレビュー")');
  await page.click('button:has-text("この内容で請求更新を実行する")');
  await page.waitForURL(/\/billing-closings\/\d+$/, { timeout: 20000 });
  closingUrl = page.url();

  // 5. 11月は請求更新済み（確定）: 売上 30,000、税 3,000、入金なし（11/30 は締め日後） → 33,000
  await page.goto(`${BASE_URL}/invoices?customer=0006&month=2026-11`);
  text = await sectionText();
  log("confirmed invoice after billing closing", text.includes("請求更新済み（確定）") && text.includes("30,000") && text.includes("33,000"), text.slice(0, 300));
  const confirmedHref = await section().locator('a:has-text("プレビュー")').getAttribute("href");
  const res2 = await page.request.get(`${BASE_URL}${confirmedHref}`);
  log("confirmed preview returns a PDF", /target=\d+$/.test(confirmedHref) && res2.status() === 200, confirmedHref);

  // 6. 12月は前回請求残を引き継いだ仮の請求書: 33,000 + 30,000 + 3,000 - 11,000 = 55,000
  await page.click('button:has-text("翌月")');
  await page.waitForURL(/month=2026-12/, { timeout: 15000 });
  await page.waitForFunction(() => document.body.innerText.includes("仮の請求書") && document.body.innerText.includes("2026/11/21"));
  text = await sectionText();
  log("next month button; draft carries over previous balance", text.includes("33,000") && text.includes("2026/11/21〜2026/12/20") && text.includes("55,000"), text.slice(0, 300));

  // 7. 10月の締め日（10/20）は、11/20 締めの請求書に含まれている
  await page.goto(`${BASE_URL}/invoices?customer=0006&month=2026-10`);
  text = await sectionText();
  log("month covered by a later closing points to that invoice", text.includes("次の請求書に含まれています") && text.includes("2026/11/20"));

  // 8. 前月ボタン
  await page.click('button:has-text("前月")');
  await page.waitForURL(/month=2026-09/, { timeout: 15000 });
  log("previous month button", true);

  // 9. 最近の請求書の一覧
  const history = page.locator("section", { hasText: "最近の請求書" });
  log("history lists the closed invoice", (await history.locator("tbody tr", { hasText: "2026/11/20" }).count()) === 1);

  // 10. 登録されていない得意先
  await page.goto(`${BASE_URL}/invoices?customer=9999&month=2026-12`);
  log("unknown customer shows an error", (await page.locator("text=登録されていません").count()) === 1);
} catch (e) {
  log("exception", false, String(e));
} finally {
  if (closingUrl) {
    await page.goto(closingUrl);
    await page.click('button:has-text("この請求更新を取り消す")');
    await page.waitForSelector("text=取消済み", { timeout: 15000 }).catch(() => {});
    log("cleanup: billing closing reversed", (await page.locator("text=取消済み").count()) >= 1);
  }
  if (printed) {
    await page.goto(`${BASE_URL}/print-jobs`);
    const row = page.locator("tbody tr", { hasText: "請求書（仮） 2026-12-20締" }).filter({ has: page.locator('button:has-text("取り消す")') });
    const n = await row.count();
    for (let i = 0; i < n; i++) {
      await row.first().locator('button:has-text("取り消す")').click();
      await page.waitForTimeout(1000);
    }
    log("cleanup: print jobs canceled", true, String(n));
  }
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
