package storage

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

type StorageBucketStat struct {
	Count int64 `json:"count"`
	Bytes int64 `json:"bytes"`
}

type ProtectedDataStat struct {
	Connections  int64 `json:"connections"`
	SavedQueries int64 `json:"saved_queries"`
	HTTPRequests int64 `json:"http_requests"`
	AIKBEntries  int64 `json:"ai_kb_entries"`
	DiaryEntries int64 `json:"diary_entries"`
}

type StorageStats struct {
	DataDir       string            `json:"data_dir"`
	TotalBytes    int64             `json:"total_bytes"`
	DBBytes       int64             `json:"db_bytes"`
	AISchemaCache StorageBucketStat `json:"ai_schema_cache"`
	Logs          StorageBucketStat `json:"logs"`
	HTTPHistory   StorageBucketStat `json:"http_history"`
	AuditLogs     StorageBucketStat `json:"audit_logs"`
	Protected     ProtectedDataStat `json:"protected"`
}

type CleanupStorageInput struct {
	AISchemaCache bool   `json:"ai_schema_cache"`
	Logs          bool   `json:"logs"`
	HTTPHistory   bool   `json:"http_history"`
	AuditLogsMode string `json:"audit_logs_mode"` // "none" | "keep_7d" | "keep_30d" | "all"
	Vacuum        bool   `json:"vacuum"`
}

type CleanupStorageResult struct {
	BeforeTotalBytes int64        `json:"before_total_bytes"`
	AfterTotalBytes  int64        `json:"after_total_bytes"`
	BeforeDBBytes    int64        `json:"before_db_bytes"`
	AfterDBBytes     int64        `json:"after_db_bytes"`
	FreedBytes       int64        `json:"freed_bytes"`
	RemovedSchemas   int64        `json:"removed_schemas"`
	RemovedLogs      int64        `json:"removed_logs"`
	RemovedHTTP      int64        `json:"removed_http"`
	RemovedAudits    int64        `json:"removed_audits"`
	Vacuumed         bool         `json:"vacuumed"`
	Stats            StorageStats `json:"stats"`
}

func (s *Store) GetStorageStats() (StorageStats, error) {
	stats := StorageStats{
		DataDir: s.dataDir,
	}

	stats.TotalBytes = dirSizeBytes(s.dataDir)
	stats.DBBytes = s.dbFilesBytes()

	// 1. AI Schema cache (snapshot_json only; notes are preserved)
	_ = s.db.QueryRow(
		`SELECT COUNT(*), COALESCE(SUM(LENGTH(CAST(snapshot_json AS BLOB))), 0)
		 FROM ai_schema_memory
		 WHERE TRIM(COALESCE(snapshot_json, '')) != '' AND TRIM(COALESCE(snapshot_json, '')) != '{}'`,
	).Scan(&stats.AISchemaCache.Count, &stats.AISchemaCache.Bytes)

	// 2. Runtime/update logs & ai_sandbox temporary files
	stats.Logs = s.logFilesStat()

	// 3. HTTP debug history
	_ = s.db.QueryRow(
		`SELECT COUNT(*), COALESCE(SUM(
			LENGTH(CAST(COALESCE(url, '') AS BLOB)) +
			LENGTH(CAST(COALESCE(request_json, '') AS BLOB)) +
			LENGTH(CAST(COALESCE(response_preview, '') AS BLOB))
		), 0) FROM http_history`,
	).Scan(&stats.HTTPHistory.Count, &stats.HTTPHistory.Bytes)

	// 4. Local audit logs
	_ = s.db.QueryRow(
		`SELECT COUNT(*), COALESCE(SUM(
			LENGTH(CAST(COALESCE(summary, '') AS BLOB)) +
			LENGTH(CAST(COALESCE(module, '') AS BLOB)) +
			LENGTH(CAST(COALESCE(action, '') AS BLOB)) + 64
		), 0) FROM audit_logs`,
	).Scan(&stats.AuditLogs.Count, &stats.AuditLogs.Bytes)

	// 5. Protected user assets summary
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM connections`).Scan(&stats.Protected.Connections)
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM saved_queries`).Scan(&stats.Protected.SavedQueries)
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM http_requests`).Scan(&stats.Protected.HTTPRequests)
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM ai_kb_entries`).Scan(&stats.Protected.AIKBEntries)
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM diary_entries`).Scan(&stats.Protected.DiaryEntries)

	return stats, nil
}

func (s *Store) CleanupStorage(in CleanupStorageInput) (CleanupStorageResult, error) {
	beforeStats, err := s.GetStorageStats()
	if err != nil {
		return CleanupStorageResult{}, err
	}
	res := CleanupStorageResult{
		BeforeTotalBytes: beforeStats.TotalBytes,
		BeforeDBBytes:    beforeStats.DBBytes,
	}

	dbModified := false

	// 1. Clear AI schema snapshots while preserving user manual notes and kb_initialized flag.
	if in.AISchemaCache {
		execRes, err := s.db.Exec(
			`UPDATE ai_schema_memory
			 SET snapshot_json = '', db_count = 0, table_count = 0, field_count = 0
			 WHERE TRIM(COALESCE(snapshot_json, '')) != '' AND TRIM(COALESCE(snapshot_json, '')) != '{}'`,
		)
		if err != nil {
			return res, fmt.Errorf("clear ai schema cache: %w", err)
		}
		if n, err := execRes.RowsAffected(); err == nil {
			res.RemovedSchemas = n
			if n > 0 {
				dbModified = true
			}
		}
	}

	// 2. Truncate log files and clean ai_sandbox temporary files.
	if in.Logs {
		res.RemovedLogs = s.cleanLogFiles()
	}

	// 3. Clear HTTP request history (saved requests remain untouched).
	if in.HTTPHistory {
		execRes, err := s.db.Exec(`DELETE FROM http_history`)
		if err != nil {
			return res, fmt.Errorf("clear http history: %w", err)
		}
		if n, err := execRes.RowsAffected(); err == nil {
			res.RemovedHTTP = n
			if n > 0 {
				dbModified = true
			}
		}
	}

	// 4. Clear or prune audit logs.
	switch in.AuditLogsMode {
	case "all":
		execRes, err := s.db.Exec(`DELETE FROM audit_logs`)
		if err != nil {
			return res, fmt.Errorf("clear audit logs: %w", err)
		}
		if n, err := execRes.RowsAffected(); err == nil {
			res.RemovedAudits = n
			if n > 0 {
				dbModified = true
			}
		}
	case "keep_7d":
		cutoff := time.Now().UTC().AddDate(0, 0, -7)
		execRes, err := s.db.Exec(`DELETE FROM audit_logs WHERE created_at < ?`, cutoff)
		if err != nil {
			return res, fmt.Errorf("prune audit logs (7d): %w", err)
		}
		if n, err := execRes.RowsAffected(); err == nil {
			res.RemovedAudits = n
			if n > 0 {
				dbModified = true
			}
		}
	case "keep_30d":
		cutoff := time.Now().UTC().AddDate(0, 0, -30)
		execRes, err := s.db.Exec(`DELETE FROM audit_logs WHERE created_at < ?`, cutoff)
		if err != nil {
			return res, fmt.Errorf("prune audit logs (30d): %w", err)
		}
		if n, err := execRes.RowsAffected(); err == nil {
			res.RemovedAudits = n
			if n > 0 {
				dbModified = true
			}
		}
	}

	// 5. Compact SQLite database to reclaim disk space.
	if in.Vacuum || dbModified {
		_, _ = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
		if _, err := s.db.Exec(`VACUUM`); err == nil {
			_, _ = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
			res.Vacuumed = true
		}
	}

	afterStats, err := s.GetStorageStats()
	if err != nil {
		return res, err
	}
	res.AfterTotalBytes = afterStats.TotalBytes
	res.AfterDBBytes = afterStats.DBBytes
	if res.BeforeTotalBytes > res.AfterTotalBytes {
		res.FreedBytes = res.BeforeTotalBytes - res.AfterTotalBytes
	}
	res.Stats = afterStats
	return res, nil
}

func (s *Store) dbFilesBytes() int64 {
	var total int64
	for _, name := range []string{"devdock.db", "devdock.db-wal", "devdock.db-shm"} {
		if info, err := os.Stat(filepath.Join(s.dataDir, name)); err == nil && !info.IsDir() {
			total += info.Size()
		}
	}
	return total
}

func (s *Store) logFilesStat() StorageBucketStat {
	var stat StorageBucketStat
	for _, name := range []string{"app.log", "update.log"} {
		if info, err := os.Stat(filepath.Join(s.dataDir, name)); err == nil && !info.IsDir() && info.Size() > 0 {
			stat.Count++
			stat.Bytes += info.Size()
		}
	}
	sandboxDir := filepath.Join(s.dataDir, "ai_sandbox")
	_ = filepath.WalkDir(sandboxDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, ierr := d.Info(); ierr == nil {
			stat.Count++
			stat.Bytes += info.Size()
		}
		return nil
	})
	return stat
}

func (s *Store) cleanLogFiles() int64 {
	var removed int64
	for _, name := range []string{"app.log", "update.log"} {
		p := filepath.Join(s.dataDir, name)
		if info, err := os.Stat(p); err == nil && !info.IsDir() && info.Size() > 0 {
			if err := os.Truncate(p, 0); err == nil {
				removed++
			}
		}
	}
	sandboxDir := filepath.Join(s.dataDir, "ai_sandbox")
	if entries, err := os.ReadDir(sandboxDir); err == nil {
		for _, entry := range entries {
			if err := os.RemoveAll(filepath.Join(sandboxDir, entry.Name())); err == nil {
				removed++
			}
		}
	}
	return removed
}

func dirSizeBytes(root string) int64 {
	var total int64
	_ = filepath.WalkDir(root, func(_ string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, ierr := d.Info(); ierr == nil {
			total += info.Size()
		}
		return nil
	})
	return total
}
