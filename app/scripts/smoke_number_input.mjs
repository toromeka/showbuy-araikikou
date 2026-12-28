// 数値の欄（数量・単価など）の確認。
// - 上下の矢印（スピンボタン）が出ない
// - キーボードの↑↓・マウスのホイールで値が変わらない（数字の入力はできる）
// 事前に `npm run dev` でアプリを起動しておいてください。データは作らない。
//   node scripts/smoke_number_input.mjs

import { chromium } from "playwright";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 8000 });

  await page.goto(`${BASE_URL}/sales-vouchers/new`);
  const qty = page.locator('input[aria-label="数量"]').first();
  await qty.waitFor();
  const appearance = await qty.evaluate((el) => getComputedStyle(el).appearance);
  // スピンボタンの見た目はブラウザの外からは取れないため、消すためのCSSが読み込まれていることを確かめる
  const spinRule = await page.evaluate(() => {
    const walk = (rules) => {
      for (const r of rules) {
        if (r.selectorText?.includes("::-webkit-inner-spin-button") && r.style.getPropertyValue("-webkit-appearance") === "none") return true;
        if (r.cssRules && walk(r.cssRules)) return true;
      }
      return false;
    };
    return Array.from(document.styleSheets).some((sh) => {
      try {
        return walk(sh.cssRules);
      } catch {
        return false;
      }
    });
  });
  log("no spin buttons (appearance textfield + spin button rule)", appearance === "textfield" && spinRule, `appearance=${appearance} rule=${spinRule}`);

  await qty.fill("5");
  await qty.press("ArrowUp");
  await qty.press("ArrowUp");
  await qty.press("ArrowDown");
  log("arrow keys do not change the value", (await qty.inputValue()) === "5", await qty.inputValue());

  await qty.hover();
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(300);
  log("mouse wheel does not change the value", (await qty.inputValue()) === "5", await qty.inputValue());

  await qty.fill("");
  await qty.type("12.5");
  log("typing numbers still works", (await qty.inputValue()) === "12.5", await qty.inputValue());
} catch (e) {
  log("unexpected error", false, String(e));
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
