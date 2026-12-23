package web

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"path"
	"strings"
	"time"

	"lugger/internal/blobs"
	"lugger/internal/store"
)

// Share links. The browser decrypts an item and encrypts a copy under a fresh key that only
// the link carries (after the #, which never reaches a server), then uploads that copy here.
// Anyone with the link can fetch the ciphertext; only the link's key (and password, if set)
// opens it. Each download is counted when it starts (POST .../open hands out a ticket the
// chunk requests must carry), so a one-time link works even for files in many chunks.

const (
	shareMaxAge       = 30 * 24 * time.Hour
	shareMaxDownloads = 1000
	ticketLife        = 6 * time.Hour // also the grace before a used-up share's copy is deleted
)

type shareTicket struct {
	share string
	until time.Time
}

// ---- the owner's side (signed in, vault unlocked) ----

type createShareReq struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"`
	Meta         []byte `json:"meta"`
	OwnerMeta    []byte `json:"ownerMeta"`
	Size         int64  `json:"size"`
	Chunks       int    `json:"chunks"`
	Body         []byte `json:"body,omitempty"` // single-chunk shares send it inline
	Expires      int64  `json:"expires"`        // unix ms
	MaxDownloads int    `json:"maxDownloads"`
	Password     bool   `json:"password"`
}

// browserOnly refuses API tokens: making public links is something a person does on the page.
func browserOnly(w http.ResponseWriter, r *http.Request) bool {
	if tokenOf(r) != nil {
		errJSON(w, http.StatusForbidden, "browser_only")
		return false
	}
	return true
}

func (s *Server) createShare(w http.ResponseWriter, r *http.Request) {
	if !browserOnly(w, r) {
		return
	}
	u := userOf(r)
	var req createShareReq
	if !readJSON(w, r, ChunkMax*2, &req) {
		return
	}
	now := time.Now()
	maxFile := s.lim().MaxFileBytes
	switch {
	case !blobs.ValidID(req.ID), !kinds[req.Kind], len(req.Meta) == 0, len(req.Meta) > metaMax,
		len(req.OwnerMeta) == 0, len(req.OwnerMeta) > metaMax,
		req.Size < 0, req.Chunks < 1, req.Chunks > int(maxFile/ChunkPlain)+1,
		len(req.Body) > ChunkMax, len(req.Body) > 0 && req.Chunks != 1,
		req.Expires <= now.UnixMilli(), req.Expires > now.Add(shareMaxAge+time.Hour).UnixMilli(),
		req.MaxDownloads < 0, req.MaxDownloads > shareMaxDownloads:
		errJSON(w, http.StatusBadRequest, "bad_share")
		return
	}
	if req.Size > maxFile {
		errJSON(w, http.StatusRequestEntityTooLarge, "file_too_large")
		return
	}
	if msg := s.roomFor(r, u.Name, req.Size); msg != "" {
		errJSON(w, http.StatusInsufficientStorage, msg)
		return
	}
	sh := &store.Share{ID: req.ID, Kind: req.Kind, Meta: req.Meta, OwnerMeta: req.OwnerMeta, Size: req.Size, Chunks: req.Chunks,
		Password: req.Password, MaxDownloads: req.MaxDownloads, ExpiresAt: req.Expires}
	if err := s.store.CreateShare(r.Context(), u.Name, sh); err != nil {
		s.fail(w, r, err)
		return
	}
	if len(req.Body) > 0 {
		if _, err := s.blobs.Write(sh.ID, 0, bytes.NewReader(req.Body), ChunkMax); err != nil {
			s.store.DeleteShare(r.Context(), u.Name, sh.ID)
			s.blobs.Delete(sh.ID)
			s.fail(w, r, err)
			return
		}
		if err := s.store.CompleteShare(r.Context(), u.Name, sh.ID); err != nil {
			s.fail(w, r, err)
			return
		}
		sh.Complete = true
		s.audit(r, "share.create", sh.ID, sh.Kind)
	}
	writeJSON(w, http.StatusCreated, sh)
}

func (s *Server) putShareChunk(w http.ResponseWriter, r *http.Request) {
	if !browserOnly(w, r) {
		return
	}
	sh, err := s.store.GetShare(r.Context(), userOf(r).Name, r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	n, ok := chunkIndex(r)
	if !ok || n >= sh.Chunks || sh.Complete {
		errJSON(w, http.StatusBadRequest, "bad_chunk")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, ChunkMax)
	if _, err := s.blobs.Write(sh.ID, n, r.Body, ChunkMax); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			errJSON(w, http.StatusRequestEntityTooLarge, "chunk_too_large")
			return
		}
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) completeShare(w http.ResponseWriter, r *http.Request) {
	if !browserOnly(w, r) {
		return
	}
	u := userOf(r)
	sh, err := s.store.GetShare(r.Context(), u.Name, r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if !s.blobs.Has(sh.ID, sh.Chunks) {
		errJSON(w, http.StatusConflict, "chunks_missing")
		return
	}
	if err := s.store.CompleteShare(r.Context(), u.Name, sh.ID); err != nil {
		s.fail(w, r, err)
		return
	}
	sh.Complete = true
	s.audit(r, "share.create", sh.ID, sh.Kind)
	writeJSON(w, http.StatusOK, sh)
}

func (s *Server) listShares(w http.ResponseWriter, r *http.Request) {
	if !browserOnly(w, r) {
		return
	}
	list, err := s.store.ListShares(r.Context(), userOf(r).Name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"shares": list})
}

func (s *Server) deleteShare(w http.ResponseWriter, r *http.Request) {
	if !browserOnly(w, r) {
		return
	}
	id := r.PathValue("id")
	if err := s.store.DeleteShare(r.Context(), userOf(r).Name, id); err != nil {
		s.fail(w, r, err)
		return
	}
	s.blobs.Delete(id)
	s.dropTickets(id)
	s.audit(r, "share.delete", id, "")
	w.WriteHeader(http.StatusNoContent)
}

// ---- anyone with the link ----

// proxied checks the proxy secret (when one is set) on routes that skip sign-in, so they are
// still only reachable through the proxy, and rate-limits each client address.
func (s *Server) proxied(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.ProxySecret != "" {
			got := r.Header.Get("X-Lugger-Proxy-Secret")
			if subtle.ConstantTimeCompare([]byte(got), []byte(s.cfg.ProxySecret)) != 1 {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
		}
		if !s.shareLimit.allow(clientAddr(r)) {
			w.Header().Set("Retry-After", "2")
			errJSON(w, http.StatusTooManyRequests, "slow_down")
			return
		}
		next(w, r)
	}
}

// clientAddr is the visitor's address: Cloudflare's header when present, else the peer.
func clientAddr(r *http.Request) string {
	if ip := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); net.ParseIP(ip) != nil {
		return ip
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func shareGone(w http.ResponseWriter, r *http.Request, s *Server, err error) {
	switch {
	case errors.Is(err, store.ErrExpired):
		errJSON(w, http.StatusGone, "expired")
	case errors.Is(err, store.ErrUsedUp):
		errJSON(w, http.StatusGone, "used_up")
	default:
		s.fail(w, r, err)
	}
}

// sharePage serves the page that opens a link. It holds no data; the key is in the address.
func (s *Server) sharePage(w http.ResponseWriter, r *http.Request) {
	b, err := fs.ReadFile(s.static, "share.html")
	if err != nil {
		http.Error(w, "page not built", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	w.Write(bytes.ReplaceAll(b, []byte(`href="/icon.svg"`), []byte(`href="/icon.svg?v=`+s.Version+`"`)))
}

// publicAsset serves the page's script, style and font files without sign-in (the share page
// needs them; they are the same open-source files for everyone and hold no data).
func (s *Server) publicAsset(w http.ResponseWriter, r *http.Request) {
	p := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if !strings.HasPrefix(p, "assets/") {
		http.NotFound(w, r)
		return
	}
	s.serveFile(w, r, p)
}

func (s *Server) getPublicShare(w http.ResponseWriter, r *http.Request) {
	if !blobs.ValidID(r.PathValue("id")) {
		errJSON(w, http.StatusNotFound, "not_found")
		return
	}
	sh, err := s.store.PublicShare(r.Context(), r.PathValue("id"), time.Now())
	if err != nil {
		shareGone(w, r, s, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Robots-Tag", "noindex")
	writeJSON(w, http.StatusOK, map[string]any{
		"id": sh.ID, "kind": sh.Kind, "meta": sh.Meta, "size": sh.Size, "chunks": sh.Chunks, "password": sh.Password,
		"expires": sh.ExpiresAt, "downloadsLeft": downloadsLeft(sh),
	})
}

func downloadsLeft(sh *store.Share) int {
	if sh.MaxDownloads == 0 {
		return -1 // no limit
	}
	return max(0, sh.MaxDownloads-sh.Downloads)
}

// openShare counts a download and hands out a ticket for its chunks.
func (s *Server) openShare(w http.ResponseWriter, r *http.Request) {
	// Same-site fetches only (a cross-site form can't set this header), so another site can't use up a link.
	if r.Header.Get("X-Requested-With") != "fetch" || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		http.Error(w, "cross-site request refused", http.StatusForbidden)
		return
	}
	id := r.PathValue("id")
	if !blobs.ValidID(id) {
		errJSON(w, http.StatusNotFound, "not_found")
		return
	}
	sh, err := s.store.OpenShare(r.Context(), id, time.Now())
	if err != nil {
		shareGone(w, r, s, err)
		return
	}
	b := make([]byte, 24)
	rand.Read(b)
	t := base64.RawURLEncoding.EncodeToString(b)
	s.tickets.Store(t, shareTicket{share: id, until: time.Now().Add(ticketLife)})
	s.log.Info("share opened", "share", id, "downloads", sh.Downloads)
	writeJSON(w, http.StatusOK, map[string]any{"ticket": t, "downloadsLeft": downloadsLeft(sh)})
}

func (s *Server) getPublicChunk(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	v, ok := s.tickets.Load(r.URL.Query().Get("t"))
	if t, _ := v.(shareTicket); !ok || t.share != id || time.Now().After(t.until) {
		errJSON(w, http.StatusForbidden, "no_ticket")
		return
	}
	// The ticket holder may finish, even if the link expires or runs out meanwhile; a deleted share is gone.
	n, ok := chunkIndex(r)
	if !ok {
		errJSON(w, http.StatusNotFound, "not_found")
		return
	}
	f, err := s.blobs.Open(id, n)
	if err != nil {
		errJSON(w, http.StatusNotFound, "not_found")
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		s.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("ETag", fmt.Sprintf(`"%s-%d"`, id, n))
	http.ServeContent(w, r, "", st.ModTime(), f)
}

func (s *Server) dropTickets(share string) {
	s.tickets.Range(func(k, v any) bool {
		if v.(shareTicket).share == share {
			s.tickets.Delete(k)
		}
		return true
	})
}

// pruneShares deletes dead shares and their chunks, and forgets old tickets (hourly).
func (s *Server) pruneShares(ctx context.Context, now time.Time) {
	ids, err := s.store.DeleteDeadShares(ctx, now, ticketLife)
	if err != nil {
		s.log.Error("share cleanup", "err", err)
	}
	for _, id := range ids {
		s.blobs.Delete(id)
		s.dropTickets(id)
	}
	if len(ids) > 0 {
		s.log.Info("removed expired or used-up share links", "count", len(ids))
	}
	s.tickets.Range(func(k, v any) bool {
		if now.After(v.(shareTicket).until) {
			s.tickets.Delete(k)
		}
		return true
	})
}
