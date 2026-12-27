// スキャンした仕入伝票の取り込み（/scan-import）の動作確認。
// - PDFを読み取ると、伝票1枚ごとに取込番号（S000001〜）付きの下書きができる
// - 仕入先は電話番号・会社名で仕入先マスタと突き合わせる（（株）・株式会社の違いは無視、決まらなければ未確定）
// - 確認画面で原本PDFと並べて表示し、読み取った明細・印字された合計との照合を出す（単価が無い行は金額÷数量）
// - 「この内容で仕入伝票を登録」で仕入伝票になり、取込番号・先方伝票番号が残る。下書きは登録済みになる
// - 取り込まない／未登録に戻す、CSV出力、同じ伝票をもう一度取り込んだときの二重取り込みの注意
// - 複数のPDFをまとめて選ぶと1ファイルずつ順に読み取る（PDFでないファイルは選べない）
// - どの伝票の種類（テンプレート）にも当てはまらない伝票には案内が出て、そこから登録するとその伝票に当てはまる
//
// 実際のAPIは呼ばず、読み取り結果は scripts/fixtures/scan-import-sample.json を使う。アプリを次のように起動しておくこと:
//   SCAN_IMPORT_FAKE_RESULT=scripts/fixtures/scan-import-sample.json npm run dev
//   DATABASE_URL=... node scripts/smoke_scan_import.mjs
// テスト用の仕入先（9901・9902）を作り、最後にテストで作ったデータと一緒に削除する。

import { chromium } from "playwright";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const results = [];
function log(step, ok, extra = "") {
  results.push({ step, ok, extra });
  console.log((ok ? "OK  " : "FAIL") + " - " + step + (extra ? " :: " + extra : ""));
}

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await db.query(
  `INSERT INTO suppliers (code, name1, phone, fax, closing_day, rounding_method) VALUES
     ('9901', '株式会社スキャン試験鋼材', '03-9999-0001', '03-9999-0002', 20, 0),
     ('9902', 'スキャン試験ベアリング株式会社', NULL, NULL, 31, 0)
   ON CONFLICT (code) DO UPDATE SET name1 = EXCLUDED.name1, phone = EXCLUDED.phone, fax = EXCLUDED.fax, is_active = TRUE`,
);
await db.query(`INSERT INTO products (code, name) VALUES ('1', '手打ち商品') ON CONFLICT (code) DO NOTHING`);
const startId = BigInt((await db.query("SELECT COALESCE(MAX(id), 0) AS m FROM scan_purchase_drafts")).rows[0].m);

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
page.on("dialog", (d) => d.accept());

// スキャンの代わりのPDF（2ページ）
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arai-scan-"));
const pdfPath = path.join(tmpDir, "scan-test.pdf");
{
  const p = await browser.newPage();
  await p.setContent(
    `<div style="page-break-after:always"><h1>納品書 A-5501</h1></div><div><h1>納品書 B-77</h1></div>`,
  );
  fs.writeFileSync(pdfPath, await p.pdf({ format: "A4" }));
  await p.close();
}

async function upload() {
  await page.goto(`${BASE_URL}/scan-import`);
  await page.setInputFiles('input[type="file"]', pdfPath);
  await page.click('button:has-text("読み取る")');
  await page.waitForSelector("text=枚の伝票を読み取りました", { timeout: 30000 });
}

async function draftsAfter(id) {
  return (await db.query("SELECT * FROM scan_purchase_drafts WHERE id > $1 ORDER BY id", [id.toString()])).rows;
}

try {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[name="loginId"]', "admin");
  await page.fill('input[name="password"]', "changeme123");
  await page.click('button:has-text("ログイン")');
  await page.waitForURL(`${BASE_URL}/`, { timeout: 15000 });
  log("login", true);

  // 1. 読み取り
  await upload();
  const drafts = await draftsAfter(startId);
  log("3 drafts created", drafts.length === 3, `${drafts.length}`);
  const nos = drafts.map((d) => d.import_no);
  const serial = nos.every((n, i) => /^S\d{6}$/.test(n) && (i === 0 || Number(n.slice(1)) === Number(nos[i - 1].slice(1)) + 1));
  log("import numbers are serial", serial, nos.join(","));
  log("supplier matched by phone", drafts[0].supplier_code === "9901", drafts[0].supplier_code);
  log("supplier matched by name ((株) ignored)", drafts[1].supplier_code === "9902", drafts[1].supplier_code);
  log("unknown supplier left unmatched", drafts[2].supplier_code === null);
  log("reiwa date converted", drafts[0].voucher_date?.toISOString?.().slice(0, 10) === "2026-12-05" || String(drafts[0].voucher_date).includes("2026"), String(drafts[0].voucher_date));
  log("empty line dropped / negative read", drafts[2].lines.length === 1 && drafts[2].lines[0].quantity === -1, JSON.stringify(drafts[2].lines));
  await page.waitForSelector('[data-testid="scan-draft-list"]');
  log("list shows drafts", (await page.locator('[data-testid="scan-draft-list"]').textContent()).includes(nos[0]));

  // 2. 確認画面（1枚目）: 仕入先・明細が入り、印字の合計と一致する
  await page.goto(`${BASE_URL}/scan-import/${drafts[0].id}`);
  await page.waitForSelector('button:has-text("この内容で仕入伝票を登録")');
  log("pdf viewer present", (await page.locator("iframe").count()) === 1);
  const supplierValue = await page.locator('input[placeholder*="F8で検索"]').first().inputValue();
  log("supplier prefilled", supplierValue === "9901", supplierValue);
  const totalsText = await page.locator('[data-testid="printed-totals"]').textContent();
  log("printed totals match", (totalsText.match(/（一致）/g) ?? []).length === 3, totalsText);
  log("supplier voucher no prefilled", (await page.locator('input[name="supplier_voucher_no"]').inputValue()) === "A-5501");

  // 3. 登録
  await page.click('button:has-text("この内容で仕入伝票を登録")');
  await page.waitForSelector('[data-testid="draft-status"]:has-text("登録済み")', { timeout: 15000 });
  const [reg] = (await db.query("SELECT * FROM scan_purchase_drafts WHERE id = $1", [drafts[0].id])).rows;
  log("draft registered", reg.status === "registered" && reg.purchase_voucher_id !== null);
  const [pv] = (await db.query("SELECT * FROM purchase_vouchers WHERE id = $1", [reg.purchase_voucher_id])).rows;
  log(
    "purchase voucher has import no / supplier voucher no / totals",
    pv.scan_import_no === nos[0] && pv.supplier_voucher_no === "A-5501" && Number(pv.subtotal_amount) === 6800 && Number(pv.total_amount) === 7480,
    `${pv.voucher_no} ${pv.scan_import_no} ${pv.supplier_voucher_no} ${pv.subtotal_amount} ${pv.total_amount}`,
  );
  const lines = (await db.query("SELECT * FROM purchase_voucher_lines WHERE voucher_id = $1 ORDER BY line_no", [pv.id])).rows;
  log("lines saved as handwrite code 1", lines.length === 2 && lines.every((l) => l.product_code === "1") && lines[0].spec === "φ20×1000");
  await page.goto(`${BASE_URL}/purchase-vouchers/${pv.id}`);
  log("voucher page shows import no", (await page.locator('[data-testid="scan-import-no"]').textContent()).includes(nos[0]));

  // 4. 2枚目: 単価が無い行は金額÷数量
  await page.goto(`${BASE_URL}/scan-import/${drafts[1].id}`);
  await page.waitForSelector('button:has-text("この内容で仕入伝票を登録")');
  const priceValues = await page.locator('tbody tr input[type="number"]').evaluateAll((els) => els.map((e) => e.value));
  log("unit price from amount / quantity", priceValues.includes("450"), priceValues.join(","));

  // 5. 3枚目: 取り込まない → 未登録に戻す
  await page.goto(`${BASE_URL}/scan-import/${drafts[2].id}`);
  await page.click('button:has-text("取り込まない")');
  await page.waitForSelector('[data-testid="draft-status"]:has-text("取り込まない")');
  log("discard", true);
  await page.click('button:has-text("未登録に戻す")');
  await page.waitForSelector('[data-testid="draft-status"]:has-text("未登録")');
  log("restore", true);

  // 5b. 新しい種類の伝票の案内 →「この伝票の種類を登録」で、読み取った会社名が入った登録画面が開き、保存すると当てはまる
  await page.goto(`${BASE_URL}/scan-import/${drafts[2].id}`);
  log("new template notice", (await page.locator('[data-testid="new-template-notice"]').count()) === 1);
  await page.click('a:has-text("この伝票の種類を登録")');
  await page.waitForSelector('textarea[name="match_names"]');
  log("template form prefilled", (await page.locator('textarea[name="match_names"]').inputValue()).includes("未登録の試験商会"));
  await page.fill('input[name="supplier_code"]', "9902");
  await page.click('button:has-text("保存")');
  await page.waitForSelector("text=伝票の種類を登録しました", { timeout: 15000 });
  const [tplDraft] = (await db.query("SELECT template_id, supplier_code FROM scan_purchase_drafts WHERE id = $1", [drafts[2].id])).rows;
  log("template applied to draft", tplDraft.template_id !== null && tplDraft.supplier_code === "9902");

  // 6. CSV出力
  const res = await page.request.get(`${BASE_URL}/scan-import/export?status=all`);
  const csv = await res.text();
  log("csv export", res.ok() && csv.includes("取込番号") && csv.includes(nos[0]) && csv.includes(pv.voucher_no) && csv.includes("深溝玉軸受"));

  // 7. 複数のファイルをまとめて選ぶと、1ファイルずつ順に読み取る（PDFでないファイルは選べない）
  {
    const before = BigInt((await db.query("SELECT COALESCE(MAX(id), 0) AS m FROM scan_purchase_drafts")).rows[0].m);
    const txtPath = path.join(tmpDir, "memo.txt");
    fs.writeFileSync(txtPath, "not a pdf");
    await page.goto(`${BASE_URL}/scan-import`);
    await page.setInputFiles('input[type="file"]', [pdfPath, pdfPath, txtPath]);
    const listText = await page.locator('[data-testid="scan-file-list"]').textContent();
    log("multiple files listed (pdf only)", (listText.match(/読み取り待ち/g) ?? []).length === 2 && (await page.locator("text=選べないファイル").count()) === 1, listText);
    await page.click('button:has-text("読み取る（2ファイル）")');
    await page.waitForSelector("text=読み取りが終わりました", { timeout: 60000 });
    const doneText = await page.locator('[data-testid="scan-file-list"]').textContent();
    const multi = await draftsAfter(before);
    log("each file read", (doneText.match(/3枚の伝票を読み取りました/g) ?? []).length === 2 && multi.length === 6 && new Set(multi.map((d) => d.file_id)).size === 2, `${multi.length}`);
  }

  // 8. 同じPDFをもう一度読み取ると、同じ仕入先・先方伝票番号の注意が出る
  const lastId = BigInt((await db.query("SELECT COALESCE(MAX(id), 0) AS m FROM scan_purchase_drafts")).rows[0].m);
  await upload();
  const again = await draftsAfter(lastId);
  await page.goto(`${BASE_URL}/scan-import/${again[0].id}`);
  const dup = page.locator('[data-testid="duplicate-warning"]');
  log("duplicate warning", (await dup.count()) === 1 && (await dup.textContent()).includes(pv.voucher_no));
} catch (e) {
  log("unexpected error", false, e instanceof Error ? e.message : String(e));
} finally {
  // テストで作ったデータを削除する
  const created = await draftsAfter(startId);
  const voucherIds = created.map((d) => d.purchase_voucher_id).filter((v) => v !== null);
  if (voucherIds.length) await db.query("DELETE FROM purchase_vouchers WHERE id = ANY($1::bigint[])", [voucherIds]);
  const fileIds = [...new Set(created.map((d) => d.file_id))];
  if (fileIds.length) await db.query("DELETE FROM scan_import_files WHERE id = ANY($1::bigint[])", [fileIds]);
  await db.query("DELETE FROM scan_voucher_templates WHERE supplier_code IN ('9901', '9902')");
  await db.query("DELETE FROM suppliers WHERE code IN ('9901', '9902')");
  await db.end();
  await browser.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
