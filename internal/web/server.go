// Package web serves Lugger's page and JSON API.
package web

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"path"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"lugger/internal/blobs"
	"lugger/internal/config"
	"lugger/internal/store"
)

//go:embed all:dist
var distFS embed.FS

// Server holds everything a request needs.
type Server struct {
	cfg     *config.Config
	store   *store.Store
	blobs   *blobs.Store
	hub     *Hub
	log     *slog.Logger
	level   *slog.LevelVar
	Version string
	Commit  string
	Built   string
	started time.Time

	static     fs.FS
	gzMu       sync.Mutex
	gzCache    map[string][]byte // embedded asset path -> gzip bytes (fixed set, so bounded)
	userLimit  *limiter
	anonLimit  *limiter
	itemLocks  sync.Map // item id -> *sync.Mutex, serialises body replacement
	tickets    sync.Map // share download ticket -> shareTicket
	shareLimit *limiter
	limits     atomic.Pointer[Limits]
}

// New builds a Server.
func New(cfg *config.Config, st *store.Store, bl *blobs.Store, log *slog.Logger, level *slog.LevelVar, version, commit, built string) (*Server, error) {
	sub, err := fs.Sub(distFS, "dist")
	if err != nil {
		return nil, err
	}
	return &Server{
		cfg: cfg, store: st, blobs: bl, hub: NewHub(), log: log, level: level,
		Version: version, Commit: commit, Built: built, started: time.Now(),
		static: sub, gzCache: map[string][]byte{},
		userLimit:  newLimiter(40, 400), // chunked uploads and downloads run several requests at once
		anonLimit:  newLimiter(2, 20),
		shareLimit: newLimiter(30, 300), // per visitor address; a big file is many chunk requests
	}, nil
}

// Hub returns the live-update hub (the background jobs publish deletions to it).
func (s *Server) Hub() *Hub { return s.hub }

// Handler returns the full HTTP handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Anonymous: liveness, readiness, and the service-worker kill switch.
	mux.HandleFunc("GET /healthz", s.healthz)
	mux.HandleFunc("GET /readyz", s.readyz)
	mux.HandleFunc("GET /sw.js", s.swKill)
	mux.HandleFunc("GET /service-worker.js", s.swKill)
	// What a phone or browser fetches to install the app; it carries no data and is fetched without the SSO cookie.
	for _, p := range []string{"/manifest.webmanifest", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png", "/icon-192.png",
		"/icon-512.png", "/icon-maskable-512.png", "/icon-monochrome-512.png", "/icon.svg", "/screenshots/{name}"} {
		mux.HandleFunc("GET "+p, s.serveInstallFile)
	}

	// Share links: anyone with the link (still through the proxy, rate-limited per address).
	mux.HandleFunc("GET /s/{id}", s.proxied(s.sharePage))
	mux.HandleFunc("GET /assets/", s.proxied(s.publicAsset))
	mux.HandleFunc("GET /api/s/{id}", s.proxied(s.getPublicShare))
	mux.HandleFunc("POST /api/s/{id}/open", s.proxied(s.openShare))
	mux.HandleFunc("GET /api/s/{id}/chunks/{n}", s.proxied(s.getPublicChunk))

	// Signed in (proxy secret + user header).
	api := http.NewServeMux()
	api.HandleFunc("GET /api/me", s.me)
	api.HandleFunc("PUT /api/vault", s.putVault)
	api.HandleFunc("POST /api/vault/reset", s.resetVault)
	api.HandleFunc("GET /api/items", s.vaulted(s.listItems))
	api.HandleFunc("POST /api/items", s.vaulted(s.createItem))
	api.HandleFunc("DELETE /api/items", s.vaulted(s.clearItems))
	api.HandleFunc("GET /api/items/{id}", s.vaulted(s.getItem))
	api.HandleFunc("PUT /api/items/{id}", s.vaulted(s.updateItem))
	api.HandleFunc("PATCH /api/items/{id}", s.vaulted(s.patchItem))
	api.HandleFunc("DELETE /api/items/{id}", s.vaulted(s.deleteItem))
	api.HandleFunc("PUT /api/items/{id}/chunks/{n}", s.vaulted(s.putChunk))
	api.HandleFunc("GET /api/items/{id}/chunks/{n}", s.vaulted(s.getChunk))
	api.HandleFunc("POST /api/items/{id}/complete", s.vaulted(s.completeItem))
	api.HandleFunc("GET /api/folders", s.vaulted(s.listFolders))
	api.HandleFunc("POST /api/folders", s.vaulted(s.createFolder))
	api.HandleFunc("PATCH /api/folders/{id}", s.vaulted(s.patchFolder))
	api.HandleFunc("DELETE /api/folders/{id}", s.vaulted(s.deleteFolder))
	api.HandleFunc("GET /api/events", s.vaulted(s.events))
	api.HandleFunc("GET /api/about", s.about)
	api.HandleFunc("GET /api/releases", s.releases)
	api.HandleFunc("PUT /api/log-level", s.setLogLevel)
	api.HandleFunc("GET /api/admin/storage", s.getStorage)
	api.HandleFunc("PUT /api/admin/storage", s.putStorage)
	api.HandleFunc("PUT /api/admin/users/{user}/quota", s.putUserQuota)
	api.HandleFunc("DELETE /api/admin/users/{user}", s.deleteUser)
	api.HandleFunc("PUT /api/profile/prefs", s.putPrefs)
	api.HandleFunc("GET /api/tokens", s.vaulted(s.listTokens))
	api.HandleFunc("POST /api/tokens", s.vaulted(s.createToken))
	api.HandleFunc("PATCH /api/tokens/{id}", s.vaulted(s.updateToken))
	api.HandleFunc("POST /api/tokens/{id}/rotate", s.vaulted(s.rotateToken))
	api.HandleFunc("DELETE /api/tokens/{id}", s.vaulted(s.revokeToken))
	api.HandleFunc("GET /api/token", s.vaulted(s.tokenInfo))
	api.HandleFunc("GET /api/shares", s.vaulted(s.listShares))
	api.HandleFunc("POST /api/shares", s.vaulted(s.createShare))
	api.HandleFunc("PUT /api/shares/{id}/chunks/{n}", s.vaulted(s.putShareChunk))
	api.HandleFunc("POST /api/shares/{id}/complete", s.vaulted(s.completeShare))
	api.HandleFunc("DELETE /api/shares/{id}", s.vaulted(s.deleteShare))
	api.HandleFunc("GET /{path...}", s.serveStatic)
	mux.Handle("/", s.signedIn(api))

	return s.recoverer(s.headers(s.compress(mux)))
}

// ---- middleware ----

func (s *Server) recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				if v == http.ErrAbortHandler {
					panic(v)
				}
				s.log.Error("panic", "path", r.URL.Path, "err", v)
				http.Error(w, "internal error", http.StatusInternalServerError)
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// CSP: Monaco injects <style> elements, so styles need 'unsafe-inline' (see SECURITY-REVIEW.md).
// Tree-sitter's syntax checker is WebAssembly, so scripts need 'wasm-unsafe-eval' (not 'unsafe-eval').
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; " +
	"form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"

func (s *Server) headers(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=(self), clipboard-write=(self)")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

type ctxKey int

const userKey ctxKey = 1

func userOf(r *http.Request) *store.User { return r.Context().Value(userKey).(*store.User) }

// signedIn checks the proxy secret, then signs the request in with an API token
// (Authorization: Bearer) or the SSO user header, and loads the user.
func (s *Server) signedIn(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.ProxySecret != "" {
			got := r.Header.Get("X-Lugger-Proxy-Secret")
			if subtle.ConstantTimeCompare([]byte(got), []byte(s.cfg.ProxySecret)) != 1 {
				s.log.Warn("request without the proxy secret", "path", r.URL.Path, "remote", r.RemoteAddr)
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
		}
		if strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
			s.tokenAuth(w, r, next)
			return
		}
		name := strings.TrimSpace(r.Header.Get(s.cfg.UserHeader))
		if name == "" && s.cfg.DevUser != "" {
			name = s.cfg.DevUser
		}
		if name == "" || len(name) > 200 {
			http.Error(w, "not signed in", http.StatusUnauthorized)
			return
		}
		name = strings.ToLower(name)
		if !s.userLimit.allow(name) {
			s.log.Warn("rate limited", "user", name, "path", r.URL.Path)
			w.Header().Set("Retry-After", "1")
			http.Error(w, "too many requests", http.StatusTooManyRequests)
			return
		}
		// CSRF: state-changing calls must be same-site fetches with our header.
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			if r.Header.Get("Sec-Fetch-Site") == "cross-site" || r.Header.Get("X-Requested-With") != "fetch" {
				http.Error(w, "cross-site request refused", http.StatusForbidden)
				return
			}
		}
		u, err := s.store.TouchUser(r.Context(), name)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		if dn, em := headerOr(r, s.cfg.NameHeader), headerOr(r, s.cfg.EmailHeader); dn != "" || em != "" {
			s.store.UpdateProfile(r.Context(), name, limitStr(dn, 200), limitStr(em, 320))
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey, u)))
	})
}

// vaulted requires the vault token, which only a browser holding the vault key can derive.
// A stolen SSO session alone can't list, read or delete anything.
func (s *Server) vaulted(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u := userOf(r)
		if u.Vault == "" {
			writeJSON(w, http.StatusPreconditionRequired, map[string]string{"error": "vault_not_set_up"})
			return
		}
		if tokenOf(r) != nil { // an API token already proves it was made from the unlocked vault
			next(w, r)
			return
		}
		tok, err := decodeToken(r.Header.Get("X-Vault-Token"))
		if err != nil || !u.TokenOK(tok) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "vault_locked"})
			return
		}
		next(w, r)
	}
}

// ---- compression ----

func compressible(ct string) bool {
	ct, _, _ = strings.Cut(ct, ";")
	switch {
	case strings.HasPrefix(ct, "text/"), ct == "application/json", ct == "application/javascript",
		ct == "text/javascript", ct == "image/svg+xml", ct == "application/wasm":
		return true
	}
	return false
}

type gzWriter struct {
	http.ResponseWriter
	gz      *gzip.Writer
	decided bool
	use     bool
}

func (g *gzWriter) WriteHeader(code int) {
	if !g.decided {
		g.decided = true
		h := g.Header()
		if h.Get("Content-Encoding") == "" && code == http.StatusOK && compressible(h.Get("Content-Type")) {
			g.use = true
			h.Del("Content-Length")
			h.Set("Content-Encoding", "gzip")
			h.Add("Vary", "Accept-Encoding")
			g.gz = gzPool.Get().(*gzip.Writer)
			g.gz.Reset(g.ResponseWriter)
		}
	}
	g.ResponseWriter.WriteHeader(code)
}

func (g *gzWriter) Write(b []byte) (int, error) {
	if !g.decided {
		if g.Header().Get("Content-Type") == "" {
			g.Header().Set("Content-Type", http.DetectContentType(b))
		}
		g.WriteHeader(http.StatusOK)
	}
	if g.use {
		return g.gz.Write(b)
	}
	return g.ResponseWriter.Write(b)
}

func (g *gzWriter) Flush() {
	if g.use {
		g.gz.Flush()
	}
	if f, ok := g.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (g *gzWriter) Unwrap() http.ResponseWriter { return g.ResponseWriter }

var gzPool = sync.Pool{New: func() any { w, _ := gzip.NewWriterLevel(nil, gzip.BestSpeed); return w }}

// compress gzips JSON and text responses. Encrypted chunks and the event stream pass through.
// The page itself carries no secrets, so BREACH does not apply.
func (s *Server) compress(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") || r.URL.Path == "/api/events" ||
			strings.Contains(r.URL.Path, "/chunks/") || strings.HasPrefix(r.URL.Path, "/assets/") {
			next.ServeHTTP(w, r)
			return
		}
		g := &gzWriter{ResponseWriter: w}
		defer func() {
			if g.use {
				g.gz.Close()
				gzPool.Put(g.gz)
			}
		}()
		next.ServeHTTP(g, r)
	})
}

// ---- static files ----

// serveStatic serves the built page. Vite names assets by content hash, so /assets/* are immutable.
func (s *Server) serveStatic(w http.ResponseWriter, r *http.Request) {
	p := strings.TrimPrefix(path.Clean("/"+r.PathValue("path")), "/")
	if p == "" || p == "." {
		s.serveIndex(w, r)
		return
	}
	s.serveFile(w, r, p)
}

// serveFile sends one built file, gzipped when that helps.
func (s *Server) serveFile(w http.ResponseWriter, r *http.Request, p string) {
	b, err := fs.ReadFile(s.static, p)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	ct := mime.TypeByExtension(path.Ext(p))
	if ct == "" {
		ct = http.DetectContentType(b)
	}
	h := w.Header()
	h.Set("Content-Type", ct)
	if strings.HasPrefix(p, "assets/") || r.URL.Query().Get("v") != "" {
		h.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		h.Set("Cache-Control", "public, max-age=86400")
	}
	if compressible(ct) && len(b) > 1024 && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		h.Set("Content-Encoding", "gzip")
		h.Add("Vary", "Accept-Encoding")
		w.Write(s.gzipped(p, b))
		return
	}
	w.Write(b)
}

func (s *Server) gzipped(p string, b []byte) []byte {
	s.gzMu.Lock()
	defer s.gzMu.Unlock()
	if z, ok := s.gzCache[p]; ok {
		return z
	}
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	zw.Write(b)
	zw.Close()
	s.gzCache[p] = buf.Bytes()
	return s.gzCache[p]
}

// serveIndex sends the page with unhashed files (theme.js, icon) stamped with the version.
func (s *Server) serveIndex(w http.ResponseWriter, r *http.Request) {
	b, err := fs.ReadFile(s.static, "index.html")
	if err != nil {
		http.Error(w, "page not built", http.StatusInternalServerError)
		return
	}
	v := "?v=" + s.Version
	b = bytes.ReplaceAll(b, []byte(`src="/theme.js"`), []byte(`src="/theme.js`+v+`"`))
	b = bytes.ReplaceAll(b, []byte(`href="/icon.svg"`), []byte(`href="/icon.svg`+v+`"`))
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(b)
}

// serveInstallFile serves the manifest and icons to anyone (they hold no data).
func (s *Server) serveInstallFile(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if strings.HasPrefix(name, "screenshots/") && !strings.HasSuffix(name, ".png") {
		http.NotFound(w, r)
		return
	}
	if name == "apple-touch-icon-precomposed.png" {
		name = "apple-touch-icon.png"
	}
	b, err := fs.ReadFile(s.static, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	ct := mime.TypeByExtension(path.Ext(name))
	if strings.HasSuffix(name, ".webmanifest") {
		ct = "application/manifest+json"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.Write(b)
}

// swKill replaces any old service worker on this host (PairDrop used to live here) with one
// that unregisters itself, so a stale worker can't hijack the page.
func (s *Server) swKill(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/javascript")
	w.Header().Set("Cache-Control", "no-store")
	w.Write([]byte(`self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())await caches.delete(k);await self.registration.unregister();for(const c of await self.clients.matchAll({type:'window'}))c.navigate(c.url)})()));
`))
}

// ---- helpers ----

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func errJSON(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

func (s *Server) fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		errJSON(w, http.StatusNotFound, "not_found")
	case errors.Is(err, store.ErrConflict):
		errJSON(w, http.StatusConflict, "changed_elsewhere")
	case errors.Is(err, store.ErrExists):
		errJSON(w, http.StatusConflict, "exists")
	case errors.Is(err, store.ErrBadParent):
		errJSON(w, http.StatusBadRequest, "bad_folder")
	case errors.Is(err, store.ErrTooMany):
		errJSON(w, http.StatusUnprocessableEntity, "too_many_folders")
	case errors.Is(err, context.Canceled):
	default:
		s.log.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
		errJSON(w, http.StatusInternalServerError, "server_error")
	}
}

func readJSON(w http.ResponseWriter, r *http.Request, max int64, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, max)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		errJSON(w, http.StatusBadRequest, "bad_request")
		return false
	}
	return true
}

// ---- rate limiting ----

type bucket struct {
	tokens float64
	last   time.Time
}

type limiter struct {
	mu      sync.Mutex
	rate    float64
	burst   float64
	buckets map[string]*bucket
}

func newLimiter(rate, burst float64) *limiter {
	return &limiter{rate: rate, burst: burst, buckets: map[string]*bucket{}}
}

func (l *limiter) allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	b, ok := l.buckets[key]
	if !ok {
		if len(l.buckets) > 10000 { // bound memory
			for k, v := range l.buckets {
				if now.Sub(v.last) > time.Minute {
					delete(l.buckets, k)
				}
			}
		}
		b = &bucket{tokens: l.burst, last: now}
		l.buckets[key] = b
	}
	b.tokens = min(l.burst, b.tokens+now.Sub(b.last).Seconds()*l.rate)
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

func limitStr(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[:n]
	}
	return s
}

func headerOr(r *http.Request, name string) string {
	if name == "" {
		return ""
	}
	return r.Header.Get(name)
}
