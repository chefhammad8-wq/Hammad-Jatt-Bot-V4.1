'use strict';

function parseJson(text, fallback) {
  if (text === null || text === undefined) return fallback;
  try { return JSON.parse(text); } catch (err) { return fallback; }
}

function plainRow(row) {
  return row ? Object.assign({}, row) : row;
}

function createRepositories(dbManager) {
  function db() { return dbManager.getDb(); }

  const settings = {
    list() {
      const rows = db().prepare('SELECT key, value FROM app_settings').all();
      const out = {};
      for (const row of rows) out[row.key] = parseJson(row.value, row.value);
      return out;
    },
    get(key, fallback) {
      const row = plainRow(db().prepare('SELECT value FROM app_settings WHERE key = ?').get(key));
      if (!row) return fallback;
      return parseJson(row.value, row.value);
    },
    seed(key, value, now) {
      db().prepare('INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)').run(key, JSON.stringify(value), now);
    },
    set(key, value, now) {
      db().prepare(`
        INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `).run(key, JSON.stringify(value), now);
    }
  };

  const preferences = {
    list() {
      const rows = db().prepare('SELECT key, value FROM user_preferences').all();
      const out = {};
      for (const row of rows) out[row.key] = parseJson(row.value, row.value);
      return out;
    },
    get(key, fallback) {
      const row = plainRow(db().prepare('SELECT value FROM user_preferences WHERE key = ?').get(key));
      if (!row) return fallback;
      return parseJson(row.value, row.value);
    },
    seed(key, value, now) {
      db().prepare('INSERT OR IGNORE INTO user_preferences (key, value, updated_at) VALUES (?, ?, ?)').run(key, JSON.stringify(value), now);
    },
    set(key, value, now) {
      db().prepare(`
        INSERT INTO user_preferences (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `).run(key, JSON.stringify(value), now);
    }
  };

  function mapProfile(row) {
    if (!row) return null;
    return {
      id: row.profile_id,
      name: row.display_name,
      kind: row.kind,
      owned: !!row.owned,
      chromeProfileDir: row.chrome_profile_dir,
      userDataDir: row.user_data_dir || null,
      status: row.status,
      hidden: !!row.hidden,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      removedAt: row.removed_at || null,
      lastLaunchedAt: row.last_launched_at || null,
      lastLaunchStatus: row.last_launch_status || null,
      lastLaunchError: row.last_launch_error || null,
      lastPid: row.last_pid === null || row.last_pid === undefined ? null : Number(row.last_pid)
    };
  }

  const chromeProfiles = {
    get(id) {
      return mapProfile(plainRow(db().prepare('SELECT * FROM chrome_profiles WHERE profile_id = ?').get(id)));
    },
    listAll() {
      return db().prepare('SELECT * FROM chrome_profiles ORDER BY created_at ASC, profile_id ASC').all().map(mapProfile);
    },
    listVisible() {
      return db().prepare(`
        SELECT * FROM chrome_profiles
        WHERE hidden = 0
        ORDER BY
          CASE kind WHEN 'personal' THEN 0 ELSE 1 END,
          CASE
            WHEN kind = 'personal' AND profile_id = 'Default' THEN -1
            WHEN kind = 'personal' AND profile_id LIKE 'Profile %' THEN CAST(SUBSTR(profile_id, 9) AS INTEGER)
            ELSE 0
          END,
          created_at ASC,
          display_name COLLATE NOCASE ASC
      `).all().map(mapProfile);
    },
    syncPersonalProfiles(detected, userDataDir, now) {
      const upsert = db().prepare(`
        INSERT INTO chrome_profiles
          (profile_id, display_name, kind, owned, chrome_profile_dir, user_data_dir, status, hidden, created_at, updated_at)
        VALUES (?, ?, 'personal', 0, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(profile_id) DO UPDATE SET
          display_name = excluded.display_name,
          kind = 'personal',
          owned = 0,
          chrome_profile_dir = excluded.chrome_profile_dir,
          user_data_dir = excluded.user_data_dir,
          status = excluded.status,
          updated_at = excluded.updated_at
        WHERE chrome_profiles.kind = 'personal' AND (
          chrome_profiles.display_name IS NOT excluded.display_name OR
          chrome_profiles.chrome_profile_dir IS NOT excluded.chrome_profile_dir OR
          chrome_profiles.user_data_dir IS NOT excluded.user_data_dir OR
          chrome_profiles.status IS NOT excluded.status OR
          chrome_profiles.owned <> 0
        )
      `);
      const markMissing = db().prepare(`
        UPDATE chrome_profiles SET status = 'Missing', updated_at = ?
        WHERE kind = 'personal' AND user_data_dir = ? AND status <> 'Missing' AND profile_id = ?
      `);
      dbManager.transaction(() => {
        const detectedIds = new Set();
        for (const p of detected) {
          detectedIds.add(p.id);
          upsert.run(p.id, p.name, p.id, userDataDir, p.status, now, now);
        }
        const existing = db().prepare("SELECT profile_id FROM chrome_profiles WHERE kind = 'personal' AND user_data_dir = ?").all(userDataDir);
        for (const row of existing) {
          if (!detectedIds.has(row.profile_id)) markMissing.run(now, userDataDir, row.profile_id);
        }
      });
    },
    insertAppProfile(profile, now) {
      db().prepare(`
        INSERT INTO chrome_profiles
          (profile_id, display_name, kind, owned, chrome_profile_dir, user_data_dir, status, hidden, created_at, updated_at)
        VALUES (?, ?, 'app', 1, 'Default', ?, 'Ready', 0, ?, ?)
      `).run(profile.id, profile.name, profile.userDataDir, now, now);
    },
    renameAppProfile(id, name, now) {
      return db().prepare("UPDATE chrome_profiles SET display_name = ?, updated_at = ? WHERE profile_id = ? AND kind = 'app' AND owned = 1").run(name, now, id).changes > 0;
    },
    updateStatus(id, status, now) {
      db().prepare('UPDATE chrome_profiles SET status = ?, updated_at = ? WHERE profile_id = ?').run(status, now, id);
    },
    deleteProfileRow(id) {
      return db().prepare('DELETE FROM chrome_profiles WHERE profile_id = ?').run(id).changes > 0;
    },
    hidePersonal(id, now) {
      return db().prepare("UPDATE chrome_profiles SET hidden = 1, removed_at = ?, updated_at = ? WHERE profile_id = ? AND kind = 'personal'").run(now, now, id).changes > 0;
    },
    restorePersonal(ids, now) {
      const restored = [];
      if (ids && ids.length) {
        const stmt = db().prepare("UPDATE chrome_profiles SET hidden = 0, removed_at = NULL, updated_at = ? WHERE profile_id = ? AND kind = 'personal' AND hidden = 1");
        for (const id of ids) {
          if (stmt.run(now, id).changes > 0) restored.push(id);
        }
      } else {
        const rows = db().prepare("SELECT profile_id FROM chrome_profiles WHERE kind = 'personal' AND hidden = 1").all();
        const stmt = db().prepare("UPDATE chrome_profiles SET hidden = 0, removed_at = NULL, updated_at = ? WHERE profile_id = ? AND kind = 'personal' AND hidden = 1");
        for (const row of rows) {
          if (stmt.run(now, row.profile_id).changes > 0) restored.push(row.profile_id);
        }
      }
      return restored;
    },
    updateLaunch(id, launch, now) {
      const status = launch.status || null;
      const error = launch.error || null;
      const pid = launch.pid === undefined || launch.pid === null ? null : Number(launch.pid);
      const launchedAt = launch.launchedAt || null;
      db().prepare(`
        UPDATE chrome_profiles
        SET last_launch_status = ?, last_launch_error = ?, last_pid = ?, last_launched_at = ?, updated_at = ?
        WHERE profile_id = ?
      `).run(status, error, pid, launchedAt, now, id);
    },
    nameExistsForApp(name, excludeId) {
      const row = db().prepare("SELECT profile_id FROM chrome_profiles WHERE kind = 'app' AND lower(display_name) = lower(?) AND profile_id <> ?").get(name, excludeId || '');
      return !!row;
    }
  };

  function mapService(row) {
    if (!row) return null;
    const images = parseJson(row.images_json, []);
    return {
      id: row.id,
      status: row.status,
      numTabs: row.num_tabs === null || row.num_tabs === undefined ? '' : row.num_tabs,
      condition: row.condition || '',
      category: row.category || '',
      title: row.title || '',
      description: row.description || '',
      price: row.price || '',
      locationMethod: row.location_method || '',
      location: row.location || '',
      images: Array.isArray(images) ? images : [],
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  const services = {
    get(id) {
      return mapService(plainRow(db().prepare('SELECT * FROM services WHERE id = ?').get(id)));
    },
    insert(rec) {
      db().prepare(`
        INSERT INTO services
          (id, status, num_tabs, condition, category, title, description, price, location_method, location, images_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        rec.id, rec.status, rec.numTabs === '' || rec.numTabs === null || rec.numTabs === undefined ? null : rec.numTabs,
        rec.condition || null, rec.category || null, rec.title || '', rec.description || '', rec.price || '',
        rec.locationMethod || null, rec.location || '', JSON.stringify(rec.images || []),
        rec.createdAt, rec.updatedAt
      );
      return rec;
    },
    update(rec) {
      db().prepare(`
        UPDATE services SET
          status = ?, num_tabs = ?, condition = ?, category = ?, title = ?, description = ?, price = ?,
          location_method = ?, location = ?, images_json = ?, updated_at = ?
        WHERE id = ?
      `).run(
        rec.status, rec.numTabs === '' || rec.numTabs === null || rec.numTabs === undefined ? null : rec.numTabs,
        rec.condition || null, rec.category || null, rec.title || '', rec.description || '', rec.price || '',
        rec.locationMethod || null, rec.location || '', JSON.stringify(rec.images || []),
        rec.updatedAt, rec.id
      );
      return rec;
    },
    delete(id) {
      return db().prepare('DELETE FROM services WHERE id = ?').run(id).changes > 0;
    },
    list(filters) {
      const where = [];
      const params = [];
      if (filters.status) { where.push('status = ?'); params.push(filters.status); }
      if (filters.category) { where.push('category = ?'); params.push(filters.category); }
      if (filters.condition) { where.push('condition = ?'); params.push(filters.condition); }
      if (filters.locationMethod) { where.push('location_method = ?'); params.push(filters.locationMethod); }
      if (filters.search) {
        const term = '%' + filters.search.replace(/[\\%_]/g, '\\$&') + '%';
        where.push("(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\' OR location LIKE ? ESCAPE '\\' OR price LIKE ? ESCAPE '\\')");
        params.push(term, term, term, term, term);
      }
      const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';
      const sortMap = {
        updated_desc: 'updated_at DESC, id ASC',
        updated_asc: 'updated_at ASC, id ASC',
        created_desc: 'created_at DESC, id ASC',
        title_asc: 'title COLLATE NOCASE ASC, id ASC'
      };
      const orderSql = sortMap[filters.sort] || sortMap.updated_desc;
      const totalRow = plainRow(db().prepare('SELECT COUNT(*) AS total FROM services' + whereSql).get(...params));
      const rows = db().prepare('SELECT * FROM services' + whereSql + ' ORDER BY ' + orderSql + ' LIMIT ? OFFSET ?').all(...params, filters.limit, filters.offset);
      return { items: rows.map(mapService), total: Number(totalRow ? totalRow.total : 0) };
    },
    stats() {
      const byStatus = {};
      for (const row of db().prepare('SELECT status, COUNT(*) AS count FROM services GROUP BY status').all()) byStatus[row.status] = Number(row.count);
      const byCategory = {};
      for (const row of db().prepare("SELECT COALESCE(NULLIF(category, ''), 'Uncategorised') AS category, COUNT(*) AS count FROM services GROUP BY COALESCE(NULLIF(category, ''), 'Uncategorised')").all()) {
        byCategory[row.category] = Number(row.count);
      }
      return {
        total: (byStatus.draft || 0) + (byStatus.service || 0),
        drafts: byStatus.draft || 0,
        services: byStatus.service || 0,
        byCategory
      };
    }
  };

  function mapActivity(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      createdAt: row.created_at,
      level: row.level,
      category: row.category,
      action: row.action,
      entityType: row.entity_type || null,
      entityId: row.entity_id || null,
      message: row.message,
      details: parseJson(row.details, null),
      durationMs: row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms)
    };
  }

  function mapLaunch(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      createdAt: row.created_at,
      profileId: row.profile_id,
      profileName: row.profile_name || '',
      kind: row.kind || '',
      mode: row.mode || '',
      status: row.status,
      error: row.error || null,
      pid: row.pid === null || row.pid === undefined ? null : Number(row.pid),
      delayMs: Number(row.delay_ms || 0),
      durationMs: row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms)
    };
  }

  function mapError(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      createdAt: row.created_at,
      source: row.source,
      action: row.action || null,
      entityType: row.entity_type || null,
      entityId: row.entity_id || null,
      message: row.message,
      stack: row.stack || null,
      details: parseJson(row.details, null),
      resolved: !!row.resolved,
      resolvedAt: row.resolved_at || null
    };
  }

  const logs = {
    insertActivity(entry) {
      const result = db().prepare(`
        INSERT INTO activity_logs (created_at, level, category, action, entity_type, entity_id, message, details, duration_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        entry.createdAt, entry.level, entry.category, entry.action, entry.entityType || null, entry.entityId || null,
        entry.message, entry.details === null || entry.details === undefined ? null : JSON.stringify(entry.details),
        entry.durationMs === null || entry.durationMs === undefined ? null : entry.durationMs
      );
      return Number(result.lastInsertRowid);
    },
    listActivity(filters) {
      const where = [];
      const params = [];
      if (filters.category) { where.push('category = ?'); params.push(filters.category); }
      if (filters.level) { where.push('level = ?'); params.push(filters.level); }
      if (filters.action) { where.push('action = ?'); params.push(filters.action); }
      if (filters.entityId) { where.push('entity_id = ?'); params.push(filters.entityId); }
      if (filters.from) { where.push('created_at >= ?'); params.push(filters.from); }
      if (filters.to) { where.push('created_at <= ?'); params.push(filters.to); }
      if (filters.search) {
        const term = '%' + filters.search.replace(/[\\%_]/g, '\\$&') + '%';
        where.push("(message LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR COALESCE(entity_id, '') LIKE ? ESCAPE '\\')");
        params.push(term, term, term);
      }
      const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';
      const totalRow = plainRow(db().prepare('SELECT COUNT(*) AS total FROM activity_logs' + whereSql).get(...params));
      const rows = db().prepare('SELECT * FROM activity_logs' + whereSql + ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?').all(...params, filters.limit, filters.offset);
      return { items: rows.map(mapActivity), total: Number(totalRow ? totalRow.total : 0), limit: filters.limit, offset: filters.offset };
    },
    insertLaunchLog(entry) {
      const result = db().prepare(`
        INSERT INTO profile_launch_logs (created_at, profile_id, profile_name, kind, mode, status, error, pid, delay_ms, duration_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        entry.createdAt, entry.profileId, entry.profileName || null, entry.kind || null, entry.mode || null,
        entry.status, entry.error || null, entry.pid === null || entry.pid === undefined ? null : entry.pid,
        entry.delayMs || 0, entry.durationMs === null || entry.durationMs === undefined ? null : entry.durationMs
      );
      return Number(result.lastInsertRowid);
    },
    listLaunchLogs(filters) {
      const where = [];
      const params = [];
      if (filters.profileId) { where.push('profile_id = ?'); params.push(filters.profileId); }
      if (filters.kind) { where.push('kind = ?'); params.push(filters.kind); }
      if (filters.mode) { where.push('mode = ?'); params.push(filters.mode); }
      if (filters.status) { where.push('status = ?'); params.push(filters.status); }
      if (filters.from) { where.push('created_at >= ?'); params.push(filters.from); }
      if (filters.to) { where.push('created_at <= ?'); params.push(filters.to); }
      if (filters.search) {
        const term = '%' + filters.search.replace(/[\\%_]/g, '\\$&') + '%';
        where.push("(profile_name LIKE ? ESCAPE '\\' OR profile_id LIKE ? ESCAPE '\\' OR COALESCE(error, '') LIKE ? ESCAPE '\\')");
        params.push(term, term, term);
      }
      const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';
      const totalRow = plainRow(db().prepare('SELECT COUNT(*) AS total FROM profile_launch_logs' + whereSql).get(...params));
      const rows = db().prepare('SELECT * FROM profile_launch_logs' + whereSql + ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?').all(...params, filters.limit, filters.offset);
      return { items: rows.map(mapLaunch), total: Number(totalRow ? totalRow.total : 0), limit: filters.limit, offset: filters.offset };
    }
  };

  const errors = {
    insertError(entry) {
      const result = db().prepare(`
        INSERT INTO error_reports (created_at, source, action, entity_type, entity_id, message, stack, details, resolved)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
      `).run(
        entry.createdAt, entry.source, entry.action || null, entry.entityType || null, entry.entityId || null,
        entry.message, entry.stack || null,
        entry.details === null || entry.details === undefined ? null : JSON.stringify(entry.details)
      );
      return Number(result.lastInsertRowid);
    },
    getError(id) {
      return mapError(plainRow(db().prepare('SELECT * FROM error_reports WHERE id = ?').get(id)));
    },
    listErrors(filters) {
      const where = [];
      const params = [];
      if (filters.source) { where.push('source = ?'); params.push(filters.source); }
      if (filters.resolved !== null && filters.resolved !== undefined) { where.push('resolved = ?'); params.push(filters.resolved ? 1 : 0); }
      if (filters.from) { where.push('created_at >= ?'); params.push(filters.from); }
      if (filters.to) { where.push('created_at <= ?'); params.push(filters.to); }
      if (filters.search) {
        const term = '%' + filters.search.replace(/[\\%_]/g, '\\$&') + '%';
        where.push("(message LIKE ? ESCAPE '\\' OR COALESCE(action, '') LIKE ? ESCAPE '\\' OR source LIKE ? ESCAPE '\\')");
        params.push(term, term, term);
      }
      const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';
      const totalRow = plainRow(db().prepare('SELECT COUNT(*) AS total FROM error_reports' + whereSql).get(...params));
      const rows = db().prepare('SELECT * FROM error_reports' + whereSql + ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?').all(...params, filters.limit, filters.offset);
      return { items: rows.map(mapError), total: Number(totalRow ? totalRow.total : 0), limit: filters.limit, offset: filters.offset };
    },
    resolveError(id, resolved, now) {
      const existing = this.getError(id);
      if (!existing) return null;
      if (resolved) {
        db().prepare('UPDATE error_reports SET resolved = 1, resolved_at = ? WHERE id = ?').run(now, id);
      } else {
        db().prepare('UPDATE error_reports SET resolved = 0, resolved_at = NULL WHERE id = ?').run(id);
      }
      return this.getError(id);
    }
  };

  function mapBatch(row) {
    if (!row) return null;
    return {
      id: row.id,
      task: row.task,
      accountId: row.account_id || '',
      status: row.status,
      total: Number(row.total || 0),
      processed: Number(row.processed || 0),
      published: Number(row.published || 0),
      failed: Number(row.failed || 0),
      manualRequired: Number(row.manual_required || 0),
      publishedManually: Number(row.published_manually || 0),
      cancelled: Number(row.cancelled || 0),
      currentPosition: row.current_position === null || row.current_position === undefined ? null : Number(row.current_position),
      currentTitle: row.current_title || '',
      message: row.message || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at || null
    };
  }

  function mapQueueItem(row) {
    if (!row) return null;
    const images = parseJson(row.images_json, []);
    return {
      id: row.id,
      batchId: row.batch_id,
      task: row.task,
      position: Number(row.position || 0),
      title: row.title || '',
      description: row.description || '',
      price: row.price || '',
      category: row.category || '',
      condition: row.condition || '',
      location: row.location || '',
      tags: row.tags || '',
      images: Array.isArray(images) ? images : [],
      sourceTitle: row.source_title || '',
      sourceDescription: row.source_description || '',
      aiMode: row.ai_mode || '',
      aiProvider: row.ai_provider || '',
      aiModel: row.ai_model || '',
      status: row.status,
      remoteId: row.remote_id || null,
      manualUrl: row.manual_url || null,
      errorCode: row.error_code || null,
      errorMessage: row.error_message || null,
      attempts: Number(row.attempts || 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      publishedAt: row.published_at || null
    };
  }

  const listingBatches = {
    insert(b) {
      db().prepare(`
        INSERT INTO listing_batches
          (id, task, account_id, status, total, processed, published, failed, manual_required, published_manually, cancelled, current_position, current_title, message, created_at, updated_at, finished_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        b.id, b.task, b.accountId || null, b.status, b.total || 0, b.processed || 0, b.published || 0, b.failed || 0,
        b.manualRequired || 0, b.publishedManually || 0, b.cancelled || 0,
        b.currentPosition === null || b.currentPosition === undefined ? null : b.currentPosition,
        b.currentTitle || null, b.message || null, b.createdAt, b.updatedAt, b.finishedAt || null
      );
      return this.get(b.id);
    },
    get(id) {
      return mapBatch(plainRow(db().prepare('SELECT * FROM listing_batches WHERE id = ?').get(id)));
    },
    update(b) {
      db().prepare(`
        UPDATE listing_batches SET
          status = ?, total = ?, processed = ?, published = ?, failed = ?, manual_required = ?,
          published_manually = ?, cancelled = ?, current_position = ?, current_title = ?, message = ?,
          updated_at = ?, finished_at = ?
        WHERE id = ?
      `).run(
        b.status, b.total || 0, b.processed || 0, b.published || 0, b.failed || 0, b.manualRequired || 0,
        b.publishedManually || 0, b.cancelled || 0,
        b.currentPosition === null || b.currentPosition === undefined ? null : b.currentPosition,
        b.currentTitle || null, b.message || null, b.updatedAt, b.finishedAt || null, b.id
      );
      return this.get(b.id);
    },
    list(limit) {
      return db().prepare('SELECT * FROM listing_batches ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit || 20).map(mapBatch);
    }
  };

  const listingQueue = {
    insert(it) {
      db().prepare(`
        INSERT INTO listing_queue
          (id, batch_id, task, position, title, description, price, category, condition, location, tags, images_json,
           source_title, source_description, ai_mode, ai_provider, ai_model, status, remote_id, manual_url,
           error_code, error_message, attempts, created_at, updated_at, published_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        it.id, it.batchId, it.task, it.position || 0, it.title || '', it.description || '', it.price || '',
        it.category || '', it.condition || '', it.location || '', it.tags || '', JSON.stringify(it.images || []),
        it.sourceTitle || '', it.sourceDescription || '', it.aiMode || null, it.aiProvider || null, it.aiModel || null,
        it.status || 'queued', it.remoteId || null, it.manualUrl || null, it.errorCode || null, it.errorMessage || null,
        it.attempts || 0, it.createdAt, it.updatedAt, it.publishedAt || null
      );
      return this.get(it.id);
    },
    get(id) {
      return mapQueueItem(plainRow(db().prepare('SELECT * FROM listing_queue WHERE id = ?').get(id)));
    },
    listByBatch(batchId) {
      return db().prepare('SELECT * FROM listing_queue WHERE batch_id = ? ORDER BY position ASC, id ASC').all(batchId).map(mapQueueItem);
    },
    listAll() {
      return db().prepare('SELECT * FROM listing_queue ORDER BY created_at DESC, position ASC').all().map(mapQueueItem);
    },
    update(it) {
      db().prepare(`
        UPDATE listing_queue SET
          title = ?, description = ?, price = ?, category = ?, condition = ?, location = ?, tags = ?, images_json = ?,
          ai_mode = ?, ai_provider = ?, ai_model = ?, status = ?, remote_id = ?, manual_url = ?,
          error_code = ?, error_message = ?, attempts = ?, updated_at = ?, published_at = ?
        WHERE id = ?
      `).run(
        it.title || '', it.description || '', it.price || '', it.category || '', it.condition || '', it.location || '',
        it.tags || '', JSON.stringify(it.images || []), it.aiMode || null, it.aiProvider || null, it.aiModel || null,
        it.status, it.remoteId || null, it.manualUrl || null, it.errorCode || null, it.errorMessage || null,
        it.attempts || 0, it.updatedAt, it.publishedAt || null, it.id
      );
      return this.get(it.id);
    },
    delete(id) {
      return db().prepare('DELETE FROM listing_queue WHERE id = ?').run(id).changes > 0;
    },
    listRecent(filters) {
      const f = filters || {};
      const where = [];
      const params = [];
      if (f.status) { where.push('status = ?'); params.push(f.status); }
      if (f.batchId) { where.push('batch_id = ?'); params.push(f.batchId); }
      const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';
      const limit = f.limit || 100;
      const offset = f.offset || 0;
      const totalRow = plainRow(db().prepare('SELECT COUNT(*) AS total FROM listing_queue' + whereSql).get(...params));
      const rows = db().prepare('SELECT * FROM listing_queue' + whereSql + ' ORDER BY created_at DESC, position ASC LIMIT ? OFFSET ?').all(...params, limit, offset);
      return { items: rows.map(mapQueueItem), total: Number(totalRow ? totalRow.total : 0) };
    },
    countByStatus() {
      const out = {};
      const rows = db().prepare('SELECT status, COUNT(*) AS n FROM listing_queue GROUP BY status').all();
      for (const row of rows) out[row.status] = Number(row.n || 0);
      return out;
    }
  };

  return { settings, preferences, chromeProfiles, services, logs, errors, listingBatches, listingQueue };
}

module.exports = { createRepositories };
