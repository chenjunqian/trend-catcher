CREATE TABLE IF NOT EXISTS scrape_tasks (
    id TEXT PRIMARY KEY,
    scheduled_date TEXT NOT NULL,
    website TEXT NOT NULL,
    item TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    raw_data TEXT,
    error_message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_date_website_status ON scrape_tasks (scheduled_date, website, status);
CREATE INDEX IF NOT EXISTS idx_date_website_item ON scrape_tasks (scheduled_date, website, item);

CREATE TABLE IF NOT EXISTS daily_summaries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    summary_date TEXT NOT NULL UNIQUE,      -- one row per date
    full_report_en TEXT NOT NULL DEFAULT '',-- English Markdown final report (1500-3000 chars)
    full_report_zh TEXT NOT NULL DEFAULT '',-- Chinese Markdown final report
    site_summaries TEXT DEFAULT '{}',       -- JSON: { "producthunt": {en,zh}, "hackernews": {en,zh}, ... }
    is_notified INTEGER DEFAULT 0,          -- 0 = not emailed, 1 = emailed
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS weekly_summaries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    week_start_date TEXT NOT NULL UNIQUE,   -- Monday date, e.g. "2026-06-01"
    full_report_en TEXT NOT NULL DEFAULT '',
    full_report_zh TEXT NOT NULL DEFAULT '',
    site_summaries TEXT DEFAULT '{}',       -- same JSON format as daily
    is_notified INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS newsletter_subscribers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    lang TEXT NOT NULL DEFAULT 'en',
    unsubscribe_token TEXT NOT NULL UNIQUE,
    is_confirmed INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL,
    confirmed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_subscribers_email ON newsletter_subscribers (email);
CREATE INDEX IF NOT EXISTS idx_subscribers_token ON newsletter_subscribers (unsubscribe_token);

CREATE TABLE IF NOT EXISTS report_media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_type TEXT NOT NULL,                  -- 'daily' | 'weekly'
    report_date TEXT NOT NULL,                  -- YYYY-MM-DD (weekly: week Monday)
    lang TEXT NOT NULL,                         -- 'en' | 'zh'
    kind TEXT NOT NULL DEFAULT 'video',
    status TEXT NOT NULL DEFAULT 'pending',     -- 'pending' | 'ready' | 'failed'
    r2_key TEXT NOT NULL,
    poster_r2_key TEXT,
    captions_r2_key TEXT,
    duration_seconds INTEGER,
    error_message TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (report_type, report_date, lang, kind)
);

CREATE INDEX IF NOT EXISTS idx_report_media_lookup ON report_media (report_type, report_date, lang, status);
