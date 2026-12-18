'use strict';

const MIGRATIONS = [
  {
    version: 1,
    name: 'core_tables',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS user_preferences (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chrome_profiles (
          profile_id TEXT PRIMARY KEY NOT NULL,
          display_name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('personal', 'app')),
          owned INTEGER NOT NULL DEFAULT 0 CHECK (owned IN (0, 1)),
          chrome_profile_dir TEXT NOT NULL,
          user_data_dir TEXT,
          status TEXT NOT NULL DEFAULT 'Ready',
          hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          removed_at TEXT,
          last_launched_at TEXT,
          last_launch_status TEXT,
          last_launch_error TEXT,
          last_pid INTEGER
        );

        CREATE TABLE IF NOT EXISTS services (
          id TEXT PRIMARY KEY NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('draft', 'service')),
          num_tabs INTEGER,
          condition TEXT,
          category TEXT,
          title TEXT,
          description TEXT,
          location_method TEXT,
          location TEXT,
          images_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS activity_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at TEXT NOT NULL,
          level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
          category TEXT NOT NULL,
          action TEXT NOT NULL,
          entity_type TEXT,
          entity_id TEXT,
          message TEXT NOT NULL,
          details TEXT,
          duration_ms INTEGER
        );

        CREATE TABLE IF NOT EXISTS error_reports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at TEXT NOT NULL,
          source TEXT NOT NULL,
          action TEXT,
          entity_type TEXT,
          entity_id TEXT,
          message TEXT NOT NULL,
          stack TEXT,
          details TEXT,
          resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
          resolved_at TEXT
        );
      `);
    }
  },
  {
    version: 2,
    name: 'launch_logs_and_indexes',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS profile_launch_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at TEXT NOT NULL,
          profile_id TEXT NOT NULL,
          profile_name TEXT,
          kind TEXT,
          mode TEXT,
          status TEXT NOT NULL,
          error TEXT,
          pid INTEGER,
          delay_ms INTEGER NOT NULL DEFAULT 0,
          duration_ms INTEGER
        );

        CREATE INDEX IF NOT EXISTS idx_chrome_profiles_kind_hidden ON chrome_profiles(kind, hidden);
        CREATE INDEX IF NOT EXISTS idx_services_status ON services(status);
        CREATE INDEX IF NOT EXISTS idx_services_updated_at ON services(updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_activity_created_at ON activity_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_activity_category_created ON activity_logs(category, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_activity_level_created ON activity_logs(level, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_error_reports_created ON error_reports(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_error_reports_resolved ON error_reports(resolved, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_launch_logs_created ON profile_launch_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_launch_logs_profile ON profile_launch_logs(profile_id, created_at DESC);
      `);
    }
  },
  {
    version: 3,
    name: 'listing_queue',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS listing_batches (
          id TEXT PRIMARY KEY NOT NULL,
          task TEXT NOT NULL,
          account_id TEXT,
          status TEXT NOT NULL DEFAULT 'queued',
          total INTEGER NOT NULL DEFAULT 0,
          processed INTEGER NOT NULL DEFAULT 0,
          published INTEGER NOT NULL DEFAULT 0,
          failed INTEGER NOT NULL DEFAULT 0,
          manual_required INTEGER NOT NULL DEFAULT 0,
          published_manually INTEGER NOT NULL DEFAULT 0,
          cancelled INTEGER NOT NULL DEFAULT 0,
          current_position INTEGER,
          current_title TEXT,
          message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          finished_at TEXT
        );

        CREATE TABLE IF NOT EXISTS listing_queue (
          id TEXT PRIMARY KEY NOT NULL,
          batch_id TEXT NOT NULL,
          task TEXT NOT NULL,
          position INTEGER NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          price TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT '',
          condition TEXT NOT NULL DEFAULT '',
          location TEXT NOT NULL DEFAULT '',
          tags TEXT NOT NULL DEFAULT '',
          images_json TEXT NOT NULL DEFAULT '[]',
          source_title TEXT NOT NULL DEFAULT '',
          source_description TEXT NOT NULL DEFAULT '',
          ai_mode TEXT,
          ai_provider TEXT,
          ai_model TEXT,
          status TEXT NOT NULL DEFAULT 'queued',
          remote_id TEXT,
          manual_url TEXT,
          error_code TEXT,
          error_message TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          published_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_listing_batches_created ON listing_batches(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_listing_queue_batch ON listing_queue(batch_id, position ASC);
        CREATE INDEX IF NOT EXISTS idx_listing_queue_status ON listing_queue(status);
        CREATE INDEX IF NOT EXISTS idx_listing_queue_created ON listing_queue(created_at DESC);
      `);
    }
  },
  {
    version: 4,
    name: 'service_price',
    up(db) {
      db.exec("ALTER TABLE services ADD COLUMN price TEXT NOT NULL DEFAULT ''");
    }
  }
];

module.exports = { MIGRATIONS };
