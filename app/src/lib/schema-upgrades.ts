import { prisma } from "@/lib/prisma";

// 本番のDBは最初に schema.sql を投入しただけで、テーブルを追加する仕組み（マイグレーション）が無い。
// そのため、後から追加したテーブルは、アプリの起動時（src/instrumentation.ts）にここで自動で作る。
// どの文も「既にあれば何もしない」書き方にしてあるので、毎回の起動で実行して問題ない。
// 新しくテーブルを追加するときは、schema.sql と prisma/schema.prisma にも同じ内容を書くこと。
const UPGRADES: string[] = [
  // 2026-09: 印刷（事務所のプリンターの指定カセットへの直接印刷）
  `
CREATE TABLE IF NOT EXISTS print_trays (
    doc_type    VARCHAR(20) PRIMARY KEY,
    cassette    SMALLINT NOT NULL CHECK (cassette BETWEEN 1 AND 9)
)
  `,
  `
INSERT INTO print_trays (doc_type, cassette) VALUES ('delivery_note', 3), ('quotation', 1), ('invoice', 2)
    ON CONFLICT (doc_type) DO NOTHING
  `,
  `

-- 印刷係（事務所でプリンターに直接印刷するパソコン）の接続キー。キーそのものは保存せず、SHA-256のハッシュだけを保存する
CREATE TABLE IF NOT EXISTS print_agents (
    id              SERIAL PRIMARY KEY,
    name            VARCHAR(60) NOT NULL,
    key_hash        VARCHAR(64) NOT NULL UNIQUE,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
)
  `,
  `

-- 印刷の依頼。画面の「印刷する」で pending として登録し、印刷係が取り出して printing → done / error にする
CREATE TABLE IF NOT EXISTS print_jobs (
    id              BIGSERIAL PRIMARY KEY,
    doc_type        VARCHAR(20) NOT NULL,
    target_id       VARCHAR(30) NOT NULL,   -- 売上伝票ID・見積書ID・請求実績ID
    title           VARCHAR(100) NOT NULL,  -- 画面表示用（例: 納品書 152445）
    cassette        SMALLINT NOT NULL,
    status          VARCHAR(10) NOT NULL DEFAULT 'pending', -- pending / printing / done / error / canceled
    error           TEXT,
    requested_by    UUID REFERENCES users(id),
    agent_id        INTEGER REFERENCES print_agents(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    picked_at       TIMESTAMPTZ,
    finished_at     TIMESTAMPTZ
)
  `,
  `
CREATE INDEX IF NOT EXISTS idx_print_jobs_status ON print_jobs(status, id)
  `,
  // 2026-12: 入金チェックリスト（旧システムの印刷物）のスキャン・スクショをAIで読み取って入金伝票にする
  `
-- 読み取りの1回分。読み取りはAIで数分かかるため、画面とは別に進め、終わったら結果を保存する
CREATE TABLE IF NOT EXISTS receipt_scans (
    id              BIGSERIAL PRIMARY KEY,
    status          VARCHAR(10) NOT NULL DEFAULT 'reading', -- reading / done / error / imported
    error           TEXT,
    result          JSONB,                  -- 読み取った内容（src/lib/receipt-scan/schema.ts の ScanResult）
    usage           JSONB,                  -- 使ったトークン数（費用の確認用）
    created_by      UUID REFERENCES users(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at     TIMESTAMPTZ,
    imported_at     TIMESTAMPTZ
)
  `,
  `
-- 読み取りに使った元のファイル（確認の画面で元の書類と見比べるため）
CREATE TABLE IF NOT EXISTS receipt_scan_files (
    id              BIGSERIAL PRIMARY KEY,
    scan_id         BIGINT NOT NULL REFERENCES receipt_scans(id) ON DELETE CASCADE,
    seq             SMALLINT NOT NULL,      -- 選んだ順（1から）
    name            VARCHAR(200) NOT NULL,
    media_type      VARCHAR(50) NOT NULL,   -- application/pdf / image/png / image/jpeg / image/webp
    data            BYTEA NOT NULL,
    UNIQUE (scan_id, seq)
)
  `,
  `
-- スキャンした仕入伝票の取り込み（2026-12）。アップロードしたPDFそのもの（確認画面で原本と見比べるため保存する）
CREATE TABLE IF NOT EXISTS scan_import_files (
    id              BIGSERIAL PRIMARY KEY,
    file_name       VARCHAR(200) NOT NULL,
    pdf             BYTEA NOT NULL,
    page_count      INTEGER,
    uploaded_by     UUID REFERENCES users(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
)
  `,
  `
-- PDFから読み取った仕入伝票1枚分の下書き。確認・修正してから仕入伝票として登録する
CREATE TABLE IF NOT EXISTS scan_purchase_drafts (
    id                  BIGSERIAL PRIMARY KEY,
    file_id             BIGINT NOT NULL REFERENCES scan_import_files(id) ON DELETE CASCADE,
    import_no           VARCHAR(15) NOT NULL UNIQUE, -- 取込番号（通し番号。例: S000123。CSVと登録した仕入伝票にも残す）
    seq_in_file         SMALLINT NOT NULL,          -- そのPDFの中で何枚目の伝票か
    page_from           SMALLINT,                   -- PDFの何ページ目から
    page_to             SMALLINT,                   -- 何ページ目まで
    status              VARCHAR(12) NOT NULL DEFAULT 'draft', -- draft（未登録）/ registered（登録済み）/ discarded（取り込まない）
    supplier_name_read  VARCHAR(120),               -- 伝票から読み取った仕入先名
    supplier_phone_read VARCHAR(40),                -- 伝票から読み取った仕入先の電話・FAX
    supplier_code       VARCHAR(10) REFERENCES suppliers(code), -- 仕入先マスタとの突き合わせ結果（確認画面で直せる）
    voucher_date        DATE,
    supplier_voucher_no VARCHAR(40),                -- 先方の伝票番号
    printed_subtotal    NUMERIC(14,2),              -- 伝票に印字された税抜金額・消費税・合計（照合用）
    printed_tax         NUMERIC(14,2),
    printed_total       NUMERIC(14,2),
    lines               JSONB NOT NULL DEFAULT '[]', -- 読み取った明細 [{product_name, spec, quantity, unit, unit_price, amount, note}]
    reading_notes       TEXT,                       -- 読み取りで気になった点（読めなかった箇所など）
    purchase_voucher_id BIGINT REFERENCES purchase_vouchers(id) ON DELETE SET NULL,
    created_by          UUID REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    registered_at       TIMESTAMPTZ
)
  `,
  `
CREATE INDEX IF NOT EXISTS idx_scan_purchase_drafts_status ON scan_purchase_drafts(status, id)
  `,
  `
-- スキャンした仕入伝票から登録した仕入伝票に、取込番号と先方の伝票番号を残す
ALTER TABLE purchase_vouchers ADD COLUMN IF NOT EXISTS scan_import_no VARCHAR(15)
  `,
  `
ALTER TABLE purchase_vouchers ADD COLUMN IF NOT EXISTS supplier_voucher_no VARCHAR(40)
  `,
  `
-- スキャンした仕入伝票の「伝票の種類」（テンプレート）。仕入先ごとに、伝票に印字された会社名・電話番号と仕入先コードを結びつけ、
-- 読み取りのメモ（「品番は規格の欄にある」など）を残す。読み取りのときに仕入先の判定と、読み取りの指示に使う
CREATE TABLE IF NOT EXISTS scan_voucher_templates (
    id              SERIAL PRIMARY KEY,
    name            VARCHAR(60) NOT NULL,          -- 表示名（例: テスト鋼材の納品書）
    supplier_code   VARCHAR(10) NOT NULL REFERENCES suppliers(code),
    match_names     TEXT NOT NULL DEFAULT '',      -- 伝票に印字された会社名（1行に1つ。複数可）
    match_phones    TEXT NOT NULL DEFAULT '',      -- 伝票に印字された電話・FAX番号（1行に1つ。複数可）
    reading_notes   TEXT,                          -- 読み取りのメモ
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_by      UUID REFERENCES users(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
)
  `,
  `
ALTER TABLE scan_purchase_drafts ADD COLUMN IF NOT EXISTS template_id INTEGER REFERENCES scan_voucher_templates(id) ON DELETE SET NULL
  `,
  `
-- 支払伝票の集計開始日。この日より前の日付の支払伝票（旧システムで旧残高を合わせるために入れた伝票など）は、
-- 仕入支払更新の支払額に含めず、支払伝票のCSVからも取り込まない
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS payment_start_date DATE
  `,
];

export async function applySchemaUpgrades(): Promise<void> {
  for (const sql of UPGRADES) {
    await prisma.$executeRawUnsafe(sql);
  }
}
