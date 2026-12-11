package web

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"lugger/internal/store"
)

// API tokens: lgt_<id>_<secret>. Clients never send the secret. They send
// lgt_<id>_<auth>, where auth = HKDF(secret, "ferry/token-auth/v1"), and keep
// HKDF(secret, "ferry/token-wrap/v1") to unwrap the vault key the browser stored for
// this token. So the server can check a token but can't use it to decrypt anything.

const tokenKey ctxKey = 2

var tokenIDRE = regexp.MustCompile(`^[a-z2-7]{12}$`)

func tokenOf(r *http.Request) *store.Token {
	t, _ := r.Context().Value(tokenKey).(*store.Token)
	return t
}

// kindOK reports whether the caller may touch items of kind (browsers: always; tokens: their kinds).
func (s *Server) kindOK(r *http.Request, kind string) bool {
	t := tokenOf(r)
	return t == nil || t.AllowsKind(kind)
}

// What a token may call. Everything else (vault, tokens, admin, profile) needs the browser.
func tokenRouteAllowed(method, path string) bool {
	switch {
	case path == "/api/me" || path == "/api/token" || path == "/api/events":
		return method == http.MethodGet
	case path == "/api/items" || strings.HasPrefix(path, "/api/items/"),
		path == "/api/folders" || strings.HasPrefix(path, "/api/folders/"):
		return true
	}
	return false
}

func clientIP(r *http.Request) string {
	// Traefik (verified by the proxy secret) puts the caller first in X-Forwarded-For.
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		ip, _, _ := strings.Cut(xff, ",")
		return strings.TrimSpace(ip)
	}
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	return host
}

// tokenAuth signs a request in with a Bearer API token.
func (s *Server) tokenAuth(w http.ResponseWriter, r *http.Request, next http.Handler) {
	ip := clientIP(r)
	deny := func(code int, msg string) {
		s.log.Warn("api token refused", "reason", msg, "ip", ip, "path", r.URL.Path)
		if !s.anonLimit.allow("badtoken:" + ip) {
			w.Header().Set("Retry-After", "10")
			errJSON(w, http.StatusTooManyRequests, "too_many_attempts")
			return
		}
		errJSON(w, code, msg)
	}
	raw := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	parts := strings.SplitN(raw, "_", 3)
	if len(parts) != 3 || parts[0] != "lgt" || !tokenIDRE.MatchString(parts[1]) {
		deny(http.StatusUnauthorized, "bad_token")
		return
	}
	auth, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(auth) != 32 {
		deny(http.StatusUnauthorized, "bad_token")
		return
	}
	t, err := s.store.GetToken(r.Context(), parts[1])
	if err != nil || !t.AuthOK(auth) {
		deny(http.StatusUnauthorized, "bad_token")
		return
	}
	if !t.Active(time.Now()) {
		deny(http.StatusUnauthorized, "token_expired_or_revoked")
		return
	}
	if !tokenRouteAllowed(r.Method, r.URL.Path) {
		errJSON(w, http.StatusForbidden, "not_for_tokens")
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead && !t.CanWrite {
		errJSON(w, http.StatusForbidden, "read_only_token")
		return
	}
	if !s.userLimit.allow(t.Owner) {
		w.Header().Set("Retry-After", "1")
		errJSON(w, http.StatusTooManyRequests, "too_many_requests")
		return
	}
	u, err := s.store.TouchUser(r.Context(), t.Owner)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.store.TouchToken(r.Context(), t.ID, ip)
	ctx := context.WithValue(context.WithValue(r.Context(), userKey, u), tokenKey, t)
	next.ServeHTTP(w, r.WithContext(ctx))
}

// tokenView is a token as its owner sees it in Settings.
type tokenView struct {
	*store.Token
	Prefix string `json:"prefix"`
	Status string `json:"status"`
}

func viewToken(t *store.Token) tokenView {
	st := "active"
	now := time.Now()
	switch {
	case t.RevokedAt != 0:
		st = "revoked"
	case t.ExpiresAt != 0 && now.Unix() >= t.ExpiresAt:
		st = "expired"
	}
	return tokenView{Token: t, Prefix: "lgt_" + t.ID, Status: st}
}

func (s *Server) listTokens(w http.ResponseWriter, r *http.Request) {
	ts, err := s.store.ListTokens(r.Context(), userOf(r).Name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := make([]tokenView, len(ts))
	for i, t := range ts {
		out[i] = viewToken(t)
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": out})
}

type tokenReq struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	CanWrite bool     `json:"canWrite"`
	Kinds    []string `json:"kinds"`
	Expires  int64    `json:"expires"`
	Auth     string   `json:"auth"`
	Wrapped  string   `json:"wrapped"`
}

func validKinds(ks []string) ([]string, bool) {
	seen := map[string]bool{}
	var out []string
	for _, k := range ks {
		if !kinds[k] {
			return nil, false
		}
		if !seen[k] {
			seen[k] = true
			out = append(out, k)
		}
	}
	return out, len(out) > 0
}

func (s *Server) checkTokenFields(w http.ResponseWriter, req *tokenReq) bool {
	req.Name = strings.TrimSpace(req.Name)
	ks, ok := validKinds(req.Kinds)
	switch {
	case req.Name == "" || len(req.Name) > 80:
		errJSON(w, http.StatusBadRequest, "bad_name")
	case !ok:
		errJSON(w, http.StatusBadRequest, "bad_kinds")
	case req.Expires != 0 && req.Expires <= time.Now().Unix():
		errJSON(w, http.StatusBadRequest, "bad_expiry")
	default:
		req.Kinds = ks
		return true
	}
	return false
}

func checkSecretParts(w http.ResponseWriter, auth, wrapped string) ([]byte, bool) {
	a, err := base64.RawURLEncoding.DecodeString(auth)
	if err != nil || len(a) != 32 || wrapped == "" || len(wrapped) > 1024 {
		errJSON(w, http.StatusBadRequest, "bad_token_material")
		return nil, false
	}
	return a, true
}

const maxActiveTokens = 50

func (s *Server) createToken(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	var req tokenReq
	if !readJSON(w, r, 4096, &req) || !s.checkTokenFields(w, &req) {
		return
	}
	if !tokenIDRE.MatchString(req.ID) {
		errJSON(w, http.StatusBadRequest, "bad_id")
		return
	}
	auth, ok := checkSecretParts(w, req.Auth, req.Wrapped)
	if !ok {
		return
	}
	if n, err := s.store.ActiveTokens(r.Context(), u.Name); err == nil && n >= maxActiveTokens {
		errJSON(w, http.StatusConflict, "too_many_tokens")
		return
	}
	t := &store.Token{ID: req.ID, Owner: u.Name, Name: req.Name, AuthHash: store.HashToken(auth), Wrapped: req.Wrapped,
		CanWrite: req.CanWrite, Kinds: req.Kinds, ExpiresAt: req.Expires}
	if err := s.store.CreateToken(r.Context(), t); err != nil {
		s.fail(w, r, err)
		return
	}
	s.audit(r, "token.create", t.ID, tokenDetail(t))
	t, _ = s.store.GetToken(r.Context(), t.ID)
	writeJSON(w, http.StatusCreated, viewToken(t))
}

func tokenDetail(t *store.Token) string {
	access := "read"
	if t.CanWrite {
		access = "read+write"
	}
	exp := "never"
	if t.ExpiresAt != 0 {
		exp = time.Unix(t.ExpiresAt, 0).UTC().Format(time.DateOnly)
	}
	return t.Name + "; " + access + "; " + strings.Join(t.Kinds, ",") + "; expires " + exp
}

func (s *Server) updateToken(w http.ResponseWriter, r *http.Request) {
	var req tokenReq
	if !readJSON(w, r, 4096, &req) || !s.checkTokenFields(w, &req) {
		return
	}
	t, err := s.store.UpdateToken(r.Context(), userOf(r).Name, r.PathValue("id"), req.Name, req.CanWrite, req.Kinds, req.Expires)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.audit(r, "token.update", t.ID, tokenDetail(t))
	writeJSON(w, http.StatusOK, viewToken(t))
}

func (s *Server) rotateToken(w http.ResponseWriter, r *http.Request) {
	var req tokenReq
	if !readJSON(w, r, 4096, &req) {
		return
	}
	auth, ok := checkSecretParts(w, req.Auth, req.Wrapped)
	if !ok {
		return
	}
	t, err := s.store.RotateToken(r.Context(), userOf(r).Name, r.PathValue("id"), store.HashToken(auth), req.Wrapped)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.audit(r, "token.rotate", t.ID, t.Name)
	writeJSON(w, http.StatusOK, viewToken(t))
}

func (s *Server) revokeToken(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.RevokeToken(r.Context(), userOf(r).Name, id); err != nil {
		s.fail(w, r, err)
		return
	}
	s.audit(r, "token.revoke", id, "")
	w.WriteHeader(http.StatusNoContent)
}

// whoami for a token: who it belongs to, what it may do, and its wrapped vault key.
func (s *Server) tokenInfo(w http.ResponseWriter, r *http.Request) {
	t := tokenOf(r)
	if t == nil {
		errJSON(w, http.StatusBadRequest, "token_only")
		return
	}
	u := userOf(r)
	used, _ := s.store.UsedBytes(r.Context(), u.Name)
	writeJSON(w, http.StatusOK, map[string]any{
		"id": t.ID, "name": t.Name, "user": u.Name, "canWrite": t.CanWrite, "kinds": t.Kinds, "expires": t.ExpiresAt,
		"wrapped": t.Wrapped, "chunkPlain": ChunkPlain, "maxFileBytes": s.lim().MaxFileBytes,
		"quotaBytes": s.quotaFor(r.Context(), u.Name), "usedBytes": used, "version": s.Version,
	})
}

// ---- profile ----

func (s *Server) putPrefs(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Prefs json.RawMessage `json:"prefs"`
	}
	if !readJSON(w, r, 4096, &req) {
		return
	}
	var probe map[string]any
	if json.Unmarshal(req.Prefs, &probe) != nil {
		errJSON(w, http.StatusBadRequest, "bad_prefs")
		return
	}
	b, _ := json.Marshal(probe)
	if err := s.store.SetPrefs(r.Context(), userOf(r).Name, string(b)); err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- admin: remove a person ----

func (s *Server) deleteUser(w http.ResponseWriter, r *http.Request) {
	if !s.adminOnly(w, r) {
		return
	}
	user := r.PathValue("user")
	var req struct {
		Confirm string `json:"confirm"`
	}
	if !readJSON(w, r, 512, &req) {
		return
	}
	if req.Confirm != user {
		errJSON(w, http.StatusBadRequest, "confirm")
		return
	}
	if user == userOf(r).Name {
		errJSON(w, http.StatusBadRequest, "not_yourself")
		return
	}
	ids, err := s.store.DeleteUser(r.Context(), user)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	for _, id := range ids {
		s.blobs.Delete(id)
	}
	s.audit(r, "user.delete", user, strconv.Itoa(len(ids))+" items deleted")
	s.hub.Publish(user, Event{Op: "reset"})
	s.getStorage(w, r)
}
