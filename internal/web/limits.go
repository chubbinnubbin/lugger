package web

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"lugger/internal/store"
)

// Limits are the storage rules in force. The environment gives the defaults; an admin can
// change them in Settings › Storage, and the change applies at once (no restart).
type Limits struct {
	MaxFileBytes   int64 `json:"maxFileBytes"`   // largest single item
	QuotaBytes     int64 `json:"quotaBytes"`     // default per person, 0 = no limit
	TotalBytes     int64 `json:"totalBytes"`     // everything in Lugger, 0 = no limit (disk is the limit)
	ClipRetainDays int   `json:"clipRetainDays"` // 0 = keep
}

const (
	keyMaxFile   = "storage.max_file_bytes"
	keyQuota     = "storage.quota_bytes"
	keyTotal     = "storage.total_bytes"
	keyClipDays  = "storage.clip_retain_days"
	maxSaneBytes = 1 << 50 // 1 PiB: anything above is a typo
)

func (s *Server) defaults() Limits {
	return Limits{MaxFileBytes: s.cfg.MaxFileBytes, QuotaBytes: s.cfg.UserQuotaBytes, ClipRetainDays: s.cfg.ClipRetainDays}
}

// LoadLimits reads saved settings over the environment defaults.
func (s *Server) LoadLimits(ctx context.Context) error {
	l := s.defaults()
	kv, err := s.store.Settings(ctx)
	if err != nil {
		return err
	}
	num := func(k string, into *int64) {
		if v, ok := kv[k]; ok {
			if n, err := strconv.ParseInt(v, 10, 64); err == nil && n >= 0 {
				*into = n
			}
		}
	}
	num(keyMaxFile, &l.MaxFileBytes)
	num(keyQuota, &l.QuotaBytes)
	num(keyTotal, &l.TotalBytes)
	days := int64(l.ClipRetainDays)
	num(keyClipDays, &days)
	l.ClipRetainDays = int(days)
	s.limits.Store(&l)
	return nil
}

func (s *Server) lim() Limits {
	if l := s.limits.Load(); l != nil {
		return *l
	}
	return s.defaults()
}

// quotaFor is the allowance that applies to user: their own, else the default. 0 = no limit.
func (s *Server) quotaFor(ctx context.Context, user string) int64 {
	if q, err := s.store.UserQuota(ctx, user); err == nil && q != nil {
		return *q
	}
	return s.lim().QuotaBytes
}

// roomFor checks one more item of size bytes against every limit; empty means it fits.
func (s *Server) roomFor(r *http.Request, user string, size int64) string {
	ctx := r.Context()
	l := s.lim()
	if size <= 0 {
		return ""
	}
	if q := s.quotaFor(ctx, user); q > 0 {
		if used, err := s.store.UsedBytes(ctx, user); err == nil && used+size > q {
			return "quota_full"
		}
	}
	if l.TotalBytes > 0 {
		if total, err := s.store.TotalBytes(ctx); err == nil && total+size > l.TotalBytes {
			return "storage_full"
		}
	}
	if free, total, err := diskSpace(s.cfg.DataDir); err == nil && total > 0 {
		after := float64(int64(free)-size) / float64(total) * 100
		if after < s.cfg.MinFreePercent {
			return "disk_full"
		}
	}
	return ""
}

// ---- Settings › Storage (admins) ----

type storageView struct {
	Limits   Limits            `json:"limits"`
	Defaults Limits            `json:"defaults"`
	Usage    []store.UserUsage `json:"usage"`
	Total    int64             `json:"total"`
	Disk     map[string]any    `json:"disk"`
	MaxFloor int64             `json:"chunkPlain"`
}

func (s *Server) adminOnly(w http.ResponseWriter, r *http.Request) bool {
	if !s.cfg.IsAdmin(userOf(r).Name) {
		errJSON(w, http.StatusForbidden, "admins_only")
		return false
	}
	return true
}

func (s *Server) getStorage(w http.ResponseWriter, r *http.Request) {
	if !s.adminOnly(w, r) {
		return
	}
	usage, err := s.store.Usage(r.Context())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	total, _ := s.store.TotalBytes(r.Context())
	free, size, _ := diskSpace(s.cfg.DataDir)
	writeJSON(w, http.StatusOK, storageView{
		Limits: s.lim(), Defaults: s.defaults(), Usage: usage, Total: total, MaxFloor: ChunkPlain,
		Disk: map[string]any{"free": free, "total": size, "minFreePercent": s.cfg.MinFreePercent},
	})
}

func (s *Server) putStorage(w http.ResponseWriter, r *http.Request) {
	if !s.adminOnly(w, r) {
		return
	}
	var req Limits
	if !readJSON(w, r, 1024, &req) {
		return
	}
	switch {
	case req.MaxFileBytes < 1<<20 || req.MaxFileBytes > maxSaneBytes:
		errJSON(w, http.StatusBadRequest, "max_file_range")
		return
	case req.QuotaBytes < 0 || req.QuotaBytes > maxSaneBytes, req.TotalBytes < 0 || req.TotalBytes > maxSaneBytes:
		errJSON(w, http.StatusBadRequest, "quota_range")
		return
	case req.ClipRetainDays < 0 || req.ClipRetainDays > 36500:
		errJSON(w, http.StatusBadRequest, "retain_range")
		return
	}
	old := s.lim()
	err := s.store.SetSettings(r.Context(), userOf(r).Name, map[string]string{
		keyMaxFile: strconv.FormatInt(req.MaxFileBytes, 10), keyQuota: strconv.FormatInt(req.QuotaBytes, 10),
		keyTotal: strconv.FormatInt(req.TotalBytes, 10), keyClipDays: strconv.Itoa(req.ClipRetainDays),
	})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if err := s.LoadLimits(r.Context()); err != nil {
		s.fail(w, r, err)
		return
	}
	s.audit(r, "settings.storage", "", fmt.Sprintf("max_file %d→%d, quota %d→%d, total %d→%d, clip_days %d→%d",
		old.MaxFileBytes, req.MaxFileBytes, old.QuotaBytes, req.QuotaBytes, old.TotalBytes, req.TotalBytes, old.ClipRetainDays, req.ClipRetainDays))
	s.hub.PublishAll(Event{Op: "limits"})
	s.getStorage(w, r)
}

func (s *Server) putUserQuota(w http.ResponseWriter, r *http.Request) {
	if !s.adminOnly(w, r) {
		return
	}
	var req struct {
		Quota *int64 `json:"quota"` // null = back to the default, 0 = no limit
	}
	if !readJSON(w, r, 256, &req) {
		return
	}
	if req.Quota != nil && (*req.Quota < 0 || *req.Quota > maxSaneBytes) {
		errJSON(w, http.StatusBadRequest, "quota_range")
		return
	}
	user := r.PathValue("user")
	if err := s.store.SetUserQuota(r.Context(), user, req.Quota); err != nil {
		s.fail(w, r, err)
		return
	}
	detail := "default"
	if req.Quota != nil {
		detail = strconv.FormatInt(*req.Quota, 10)
	}
	s.audit(r, "settings.user_quota", user, detail)
	s.hub.Publish(user, Event{Op: "limits"})
	s.getStorage(w, r)
}

// retentionCutoff is when unpinned clips expire (zero time = never).
func (s *Server) retentionCutoff(now time.Time) time.Time {
	if d := s.lim().ClipRetainDays; d > 0 {
		return now.AddDate(0, 0, -d)
	}
	return time.Time{}
}
