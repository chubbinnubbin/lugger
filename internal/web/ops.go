package web

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"syscall"
	"time"

	"lugger/internal/store"
)

func diskSpace(dir string) (free, total uint64, err error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return 0, 0, err
	}
	return st.Bavail * uint64(st.Bsize), st.Blocks * uint64(st.Bsize), nil
}

func (s *Server) healthz(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Write([]byte("ok"))
}

// Backup is the status file the nightly backup writes.
type Backup struct {
	OK    bool   `json:"ok"`
	Time  int64  `json:"time"`
	File  string `json:"file"`
	Bytes int64  `json:"bytes"`
	Error string `json:"error,omitempty"`
}

// LastBackup reads data/backups/last-backup.json.
func LastBackup(dataDir string) (*Backup, error) {
	b, err := os.ReadFile(filepath.Join(dataDir, "backups", "last-backup.json"))
	if err != nil {
		return nil, err
	}
	var out Backup
	return &out, json.Unmarshal(b, &out)
}

// readyz names checks and results only, never details.
func (s *Server) readyz(w http.ResponseWriter, r *http.Request) {
	if !s.anonLimit.allow("readyz") {
		w.Header().Set("Retry-After", "1")
		http.Error(w, "too many requests", http.StatusTooManyRequests)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	checks := map[string]string{}
	ok := true
	set := func(name string, good bool, bad string) {
		if good {
			checks[name] = "ok"
		} else {
			checks[name], ok = bad, false
		}
	}
	set("database", s.store.Ping(ctx) == nil, "fail")
	shipped, _ := store.Migrations()
	applied, err := s.store.AppliedMigrations(ctx)
	set("migrations", err == nil && applied >= len(shipped), "pending")
	free, total, err := diskSpace(s.cfg.DataDir)
	set("disk", err == nil && total > 0 && float64(free)/float64(total) >= 0.10, "low")
	if b, err := LastBackup(s.cfg.DataDir); err != nil {
		// No backup yet is fine for the first 36 hours after start.
		set("backup", time.Since(s.started) < 36*time.Hour, "missing")
	} else {
		set("backup", b.OK && time.Since(time.Unix(b.Time, 0)) < 36*time.Hour, "stale")
	}
	status, code := "ok", http.StatusOK
	if !ok {
		status, code = "fail", http.StatusServiceUnavailable
	}
	writeJSON(w, code, map[string]any{"status": status, "version": s.Version, "checks": checks})
}

// about feeds Settings › About (admins only).
func (s *Server) about(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	if !s.cfg.IsAdmin(u.Name) {
		errJSON(w, http.StatusForbidden, "admins_only")
		return
	}
	ctx := r.Context()
	dbSize, _ := s.store.SizeBytes(ctx)
	sqliteV, _ := s.store.SQLiteVersion(ctx)
	free, total, _ := diskSpace(s.cfg.DataDir)
	counts, users, err := s.store.Counts(ctx)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	now := time.Now()
	dbSeries, _ := s.store.Series(ctx, "db_size_bytes", now.AddDate(0, 0, -30))
	freeSeries, _ := s.store.Series(ctx, "disk_free_bytes", now.AddDate(0, 0, -30))
	shipped, _ := store.Migrations()
	applied, _ := s.store.AppliedMigrations(ctx)
	backup, _ := LastBackup(s.cfg.DataDir)
	host, _ := os.Hostname()
	writeJSON(w, http.StatusOK, map[string]any{
		"version": s.Version, "commit": s.Commit, "built": s.Built,
		"started": s.started.Unix(), "host": host, "goVersion": runtime.Version(),
		"database": map[string]any{"name": filepath.Base(s.store.Path), "engine": "SQLite " + sqliteV, "bytes": dbSize, "series": dbSeries},
		"disk":     map[string]any{"free": free, "total": total, "series": freeSeries, "runsOutDays": RunsOutDays(freeSeries)},
		"items":    counts, "users": users,
		"migrations": map[string]int{"applied": applied, "shipped": len(shipped)},
		"backup":     backup,
		"settings": map[string]any{
			"clipRetainDays": s.lim().ClipRetainDays, "maxFileBytes": s.lim().MaxFileBytes,
			"userQuotaBytes": s.lim().QuotaBytes, "totalBytes": s.lim().TotalBytes, "minFreePercent": s.cfg.MinFreePercent,
			"logLevel": strings.ToLower(s.level.Level().String()),
		},
	})
}

// RunsOutDays fits a straight line over the last 14 days of disk-free readings.
// Returns -1 when free space isn't falling or there are fewer than 2 days of data.
func RunsOutDays(series []store.Point) float64 {
	if len(series) < 2 {
		return -1
	}
	last := series[len(series)-1]
	cut := last.At - 14*86400
	i := sort.Search(len(series), func(i int) bool { return series[i].At >= cut })
	first := series[i]
	days := float64(last.At-first.At) / 86400
	if days < 2 || first.Value <= last.Value {
		return -1
	}
	return last.Value / (first.Value - last.Value) * days
}

// setLogLevel changes the log level without a restart (admins only).
func (s *Server) setLogLevel(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	if !s.cfg.IsAdmin(u.Name) {
		errJSON(w, http.StatusForbidden, "admins_only")
		return
	}
	var req struct {
		Level string `json:"level"`
	}
	if !readJSON(w, r, 256, &req) {
		return
	}
	var lv slog.Level
	if err := lv.UnmarshalText([]byte(req.Level)); err != nil {
		errJSON(w, http.StatusBadRequest, "bad_level")
		return
	}
	s.level.Set(lv)
	s.audit(r, "settings.log_level", "", req.Level)
	writeJSON(w, http.StatusOK, map[string]string{"level": strings.ToLower(lv.String())})
}
