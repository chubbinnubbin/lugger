package web

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// RunJobs runs the hourly housekeeping until ctx ends: storage readings, retention,
// orphan sweep and the nightly database backup.
func (s *Server) RunJobs(ctx context.Context) {
	s.hourly(ctx)
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.hourly(ctx)
		}
	}
}

func (s *Server) hourly(ctx context.Context) {
	now := time.Now()
	if size, err := s.store.SizeBytes(ctx); err == nil {
		s.store.RecordMetric(ctx, "db_size_bytes", float64(size), now)
	}
	if free, total, err := diskSpace(s.cfg.DataDir); err == nil {
		s.store.RecordMetric(ctx, "disk_free_bytes", float64(free), now)
		s.store.RecordMetric(ctx, "disk_total_bytes", float64(total), now)
		if total > 0 {
			if pct := float64(free) / float64(total) * 100; pct < 20 {
				s.log.Warn("disk space low", "free_percent", fmt.Sprintf("%.1f", pct))
			}
		}
	}
	if err := s.store.PruneMetrics(ctx, now.AddDate(-2, 0, 0)); err != nil {
		s.log.Error("prune metrics", "err", err)
	}

	// Retention: old unpinned clips (when set) and uploads abandoned for a day.
	ids, err := s.store.DeleteExpired(ctx, s.retentionCutoff(now), now.Add(-24*time.Hour))
	if err != nil {
		s.log.Error("retention", "err", err)
	}
	for _, id := range ids {
		s.blobs.Delete(id)
	}
	if len(ids) > 0 {
		s.log.Info("retention removed items", "count", len(ids))
		s.hub.PublishAll(Event{Op: "resync"})
	}

	s.pruneShares(ctx, now)

	// Blob folders with no database row (a crash between steps) are removed after a day.
	if keep, err := s.store.AllItemIDs(ctx); err == nil {
		if n, err := s.blobs.Sweep(keep, now.Add(-24*time.Hour)); err == nil && n > 0 {
			s.log.Info("removed orphaned blobs", "count", n)
		}
	}

	s.backupIfDue(ctx, now)
}

// backupIfDue copies the database once a day (VACUUM INTO gives a consistent copy while running)
// and keeps 14. Item blobs are already encrypted files; back up the data volume for those.
func (s *Server) backupIfDue(ctx context.Context, now time.Time) {
	dir := filepath.Join(s.cfg.DataDir, "backups")
	if last, err := LastBackup(s.cfg.DataDir); err == nil && last.OK && now.Sub(time.Unix(last.Time, 0)) < 23*time.Hour {
		return
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		s.log.Error("backup dir", "err", err)
		return
	}
	name := "lugger-" + now.Format("20060102-150405") + ".db"
	file := filepath.Join(dir, name)
	status := Backup{Time: now.Unix(), File: name}
	_, err := s.store.DB.ExecContext(ctx, `VACUUM INTO ?`, file)
	if err == nil {
		var st os.FileInfo
		if st, err = os.Stat(file); err == nil {
			status.OK, status.Bytes = true, st.Size()
		}
	}
	if err != nil {
		status.Error = err.Error()
		s.log.Error("backup failed", "err", err)
	} else {
		s.log.Info("backup written", "file", name, "bytes", status.Bytes)
	}
	b, _ := json.Marshal(status)
	tmp := filepath.Join(dir, ".last-backup.json")
	if os.WriteFile(tmp, b, 0o600) == nil {
		os.Rename(tmp, filepath.Join(dir, "last-backup.json"))
	}
	// keep the newest 14
	entries, _ := os.ReadDir(dir)
	var dbs []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "lugger-") && strings.HasSuffix(e.Name(), ".db") {
			dbs = append(dbs, e.Name())
		}
	}
	sort.Strings(dbs)
	for len(dbs) > 14 {
		os.Remove(filepath.Join(dir, dbs[0]))
		dbs = dbs[1:]
	}
}
