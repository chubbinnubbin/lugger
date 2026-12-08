package web

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"lugger/internal/blobs"
	"lugger/internal/config"
	"lugger/internal/store"
)

const secret = "test-proxy-secret-0123456789abcdef"

func newTestServer(t *testing.T) (http.Handler, *Server) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	bl, err := blobs.New(dir + "/blobs")
	if err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{Listen: ":0", DataDir: dir, UserHeader: "X-authentik-username", NameHeader: "X-authentik-name", EmailHeader: "X-authentik-email", ProxySecret: secret,
		MaxFileBytes: 64 << 20, MinFreePercent: 0, Admins: []string{"admin"}}
	lv := new(slog.LevelVar)
	srv, err := New(cfg, st, bl, slog.New(slog.NewTextHandler(io.Discard, nil)), lv, "test", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.LoadLimits(context.Background()); err != nil {
		t.Fatal(err)
	}
	return srv.Handler(), srv
}

type req struct {
	method, path, user string
	body               []byte
	noSecret, noFetch  bool
	token              string
	header             map[string]string
}

func do(t *testing.T, h http.Handler, r req) *httptest.ResponseRecorder {
	t.Helper()
	q := httptest.NewRequest(r.method, r.path, bytes.NewReader(r.body))
	if !r.noSecret {
		q.Header.Set("X-Lugger-Proxy-Secret", secret)
	}
	if r.user != "" {
		q.Header.Set("X-authentik-username", r.user)
	}
	if !r.noFetch {
		q.Header.Set("X-Requested-With", "fetch")
	}
	if r.token != "" {
		q.Header.Set("X-Vault-Token", r.token)
	}
	if strings.HasPrefix(string(r.body), "{") {
		q.Header.Set("Content-Type", "application/json")
	}
	for k, v := range r.header {
		q.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, q)
	return w
}

func token(b byte) string { return base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{b}, 32)) }

func setupVault(t *testing.T, h http.Handler, user, tok string) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"vault": map[string]any{"v": 1, "wrapped": "x"}, "token": tok})
	if w := do(t, h, req{method: "PUT", path: "/api/vault", user: user, body: body}); w.Code != 200 {
		t.Fatalf("create vault: %d %s", w.Code, w.Body)
	}
}

func TestSecurityHeaders(t *testing.T) {
	h, _ := newTestServer(t)
	for _, path := range []string{"/healthz", "/", "/api/me"} {
		w := do(t, h, req{method: "GET", path: path, user: "ada"})
		for _, k := range []string{"Content-Security-Policy", "Strict-Transport-Security", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", "Permissions-Policy", "Cross-Origin-Opener-Policy", "Cross-Origin-Resource-Policy"} {
			if w.Header().Get(k) == "" {
				t.Errorf("%s: missing %s", path, k)
			}
		}
		if csp := w.Header().Get("Content-Security-Policy"); strings.Contains(csp, "'unsafe-eval'") {
			t.Errorf("CSP allows unsafe-eval: %s", csp)
		}
	}
}

func TestProxySecretAndUserRequired(t *testing.T) {
	h, _ := newTestServer(t)
	if w := do(t, h, req{method: "GET", path: "/api/me", user: "ada", noSecret: true}); w.Code != 403 {
		t.Errorf("no proxy secret: got %d, want 403", w.Code)
	}
	if w := do(t, h, req{method: "GET", path: "/api/me"}); w.Code != 401 {
		t.Errorf("no user: got %d, want 401", w.Code)
	}
	if w := do(t, h, req{method: "GET", path: "/", noSecret: true}); w.Code != 403 {
		t.Errorf("page without proxy secret: got %d, want 403", w.Code)
	}
	// health endpoints stay open for the container healthcheck and monitoring
	for _, p := range []string{"/healthz", "/readyz", "/sw.js"} {
		// readyz may be 503 on a nearly full test disk; it just must not ask for sign-in
		if w := do(t, h, req{method: "GET", path: p, noSecret: true}); w.Code == 401 || w.Code == 403 {
			t.Errorf("%s: got %d, want it open", p, w.Code)
		}
	}
}

func TestCSRF(t *testing.T) {
	h, _ := newTestServer(t)
	body := []byte(`{"vault":{"v":1},"token":"` + token(1) + `"}`)
	if w := do(t, h, req{method: "PUT", path: "/api/vault", user: "ada", body: body, noFetch: true}); w.Code != 403 {
		t.Errorf("missing X-Requested-With: got %d, want 403", w.Code)
	}
	if w := do(t, h, req{method: "PUT", path: "/api/vault", user: "ada", body: body, header: map[string]string{"Sec-Fetch-Site": "cross-site"}}); w.Code != 403 {
		t.Errorf("cross-site: got %d, want 403", w.Code)
	}
}

func TestVaultTokenGuardsItems(t *testing.T) {
	h, _ := newTestServer(t)
	if w := do(t, h, req{method: "GET", path: "/api/items", user: "ada"}); w.Code != http.StatusPreconditionRequired {
		t.Errorf("before setup: got %d, want 428", w.Code)
	}
	setupVault(t, h, "ada", token(7))
	if w := do(t, h, req{method: "GET", path: "/api/items", user: "ada"}); w.Code != 403 {
		t.Errorf("no token: got %d, want 403", w.Code)
	}
	if w := do(t, h, req{method: "GET", path: "/api/items", user: "ada", token: token(8)}); w.Code != 403 {
		t.Errorf("wrong token: got %d, want 403", w.Code)
	}
	if w := do(t, h, req{method: "GET", path: "/api/items", user: "ada", token: token(7)}); w.Code != 200 {
		t.Errorf("right token: got %d, want 200", w.Code)
	}
	// a second vault can't overwrite the first
	body, _ := json.Marshal(map[string]any{"vault": map[string]any{"v": 2}})
	if w := do(t, h, req{method: "PUT", path: "/api/vault", user: "ada", body: body}); w.Code != 403 {
		t.Errorf("replace vault without token: got %d, want 403", w.Code)
	}
	if w := do(t, h, req{method: "PUT", path: "/api/vault", user: "ada", body: body, token: token(7)}); w.Code != 200 {
		t.Errorf("replace vault with token: got %d, want 200", w.Code)
	}
}

func TestItemLifecycleAndIsolation(t *testing.T) {
	h, _ := newTestServer(t)
	setupVault(t, h, "ada", token(1))
	setupVault(t, h, "bob", token(2))
	id := "abcdefghijklmnopqrstuvwxyz"

	// single-request item
	body, _ := json.Marshal(map[string]any{"id": id, "kind": "code", "meta": []byte("m1"), "size": 5, "chunks": 1, "body": []byte("cipher")})
	if w := do(t, h, req{method: "POST", path: "/api/items", user: "ada", token: token(1), body: body}); w.Code != 201 {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	w := do(t, h, req{method: "GET", path: "/api/items/" + id + "/chunks/0", user: "ada", token: token(1)})
	if w.Code != 200 || w.Body.String() != "cipher" {
		t.Fatalf("read chunk: %d %q", w.Code, w.Body)
	}
	// bob can't see, read, or overwrite ada's item
	if w := do(t, h, req{method: "GET", path: "/api/items/" + id + "/chunks/0", user: "bob", token: token(2)}); w.Code != 404 {
		t.Errorf("other user read: got %d, want 404", w.Code)
	}
	if w := do(t, h, req{method: "POST", path: "/api/items", user: "bob", token: token(2), body: body}); w.Code != 409 {
		t.Errorf("other user reusing id: got %d, want 409", w.Code)
	}
	if w := do(t, h, req{method: "GET", path: "/api/items/" + id + "/chunks/0", user: "ada", token: token(1)}); w.Body.String() != "cipher" {
		t.Errorf("ada's blob changed after bob's attempt: %q", w.Body)
	}

	// update with the right rev, then a stale rev conflicts
	up, _ := json.Marshal(map[string]any{"rev": 1, "meta": []byte("m2"), "size": 6, "body": []byte("cipher2")})
	if w := do(t, h, req{method: "PUT", path: "/api/items/" + id, user: "ada", token: token(1), body: up}); w.Code != 200 {
		t.Fatalf("update: %d %s", w.Code, w.Body)
	}
	if w := do(t, h, req{method: "PUT", path: "/api/items/" + id, user: "ada", token: token(1), body: up}); w.Code != 409 {
		t.Errorf("stale update: got %d, want 409", w.Code)
	}

	// chunked upload: incomplete items are hidden until complete
	id2 := "bcdefghijklmnopqrstuvwxyz2"
	body2, _ := json.Marshal(map[string]any{"id": id2, "kind": "file", "meta": []byte("m"), "size": 10, "chunks": 2})
	do(t, h, req{method: "POST", path: "/api/items", user: "ada", token: token(1), body: body2})
	if w := do(t, h, req{method: "POST", path: "/api/items/" + id2 + "/complete", user: "ada", token: token(1)}); w.Code != 409 {
		t.Errorf("complete with missing chunks: got %d, want 409", w.Code)
	}
	for _, n := range []string{"0", "1"} {
		if w := do(t, h, req{method: "PUT", path: "/api/items/" + id2 + "/chunks/" + n, user: "ada", token: token(1), body: []byte("part" + n)}); w.Code != 204 {
			t.Fatalf("chunk %s: %d", n, w.Code)
		}
	}
	if w := do(t, h, req{method: "PUT", path: "/api/items/" + id2 + "/chunks/2", user: "ada", token: token(1), body: []byte("x")}); w.Code != 400 {
		t.Errorf("chunk past the end: got %d, want 400", w.Code)
	}
	if w := do(t, h, req{method: "POST", path: "/api/items/" + id2 + "/complete", user: "ada", token: token(1)}); w.Code != 200 {
		t.Fatalf("complete: %d %s", w.Code, w.Body)
	}
	var list struct{ Items []store.Item }
	json.Unmarshal(do(t, h, req{method: "GET", path: "/api/items", user: "ada", token: token(1)}).Body.Bytes(), &list)
	if len(list.Items) != 2 {
		t.Errorf("list: got %d items, want 2", len(list.Items))
	}
	if w := do(t, h, req{method: "DELETE", path: "/api/items/" + id2, user: "ada", token: token(1)}); w.Code != 204 {
		t.Errorf("delete: %d", w.Code)
	}
}

func TestBadInputRefused(t *testing.T) {
	h, _ := newTestServer(t)
	setupVault(t, h, "ada", token(1))
	for name, b := range map[string]map[string]any{
		"bad id":           {"id": "../../etc", "kind": "code", "meta": []byte("m"), "size": 1, "chunks": 1},
		"bad kind":         {"id": "abcdefghijklmnopqrstuvwxyz", "kind": "exe", "meta": []byte("m"), "size": 1, "chunks": 1},
		"multi-chunk note": {"id": "abcdefghijklmnopqrstuvwxyz", "kind": "note", "meta": []byte("m"), "size": 1, "chunks": 3},
	} {
		body, _ := json.Marshal(b)
		if w := do(t, h, req{method: "POST", path: "/api/items", user: "ada", token: token(1), body: body}); w.Code != 400 {
			t.Errorf("%s: got %d, want 400", name, w.Code)
		}
	}
}

func TestAboutIsAdminOnly(t *testing.T) {
	h, _ := newTestServer(t)
	if w := do(t, h, req{method: "GET", path: "/api/about", user: "ada"}); w.Code != 403 {
		t.Errorf("non-admin: got %d, want 403", w.Code)
	}
	if w := do(t, h, req{method: "GET", path: "/api/about", user: "admin"}); w.Code != 200 {
		t.Errorf("admin: got %d, want 200", w.Code)
	}
}

func TestReadyz(t *testing.T) {
	h, _ := newTestServer(t)
	w := do(t, h, req{method: "GET", path: "/readyz", noSecret: true})
	var got struct {
		Status string
		Checks map[string]string
	}
	json.Unmarshal(w.Body.Bytes(), &got)
	for _, c := range []string{"database", "migrations", "disk", "backup"} {
		if _, ok := got.Checks[c]; !ok {
			t.Errorf("readyz missing check %s", c)
		}
	}
	if got.Checks["database"] != "ok" || got.Checks["migrations"] != "ok" {
		t.Errorf("readyz: %+v", got)
	}
}

func TestRunsOutDays(t *testing.T) {
	day := int64(86400)
	if RunsOutDays([]store.Point{{At: 0, Value: 100}}) != -1 {
		t.Error("one point should give -1")
	}
	// 100 → 80 over 10 days: 2/day, 80 left → 40 days
	got := RunsOutDays([]store.Point{{At: 0, Value: 100}, {At: 10 * day, Value: 80}})
	if got < 39.9 || got > 40.1 {
		t.Errorf("got %.1f, want 40", got)
	}
	if RunsOutDays([]store.Point{{At: 0, Value: 80}, {At: 10 * day, Value: 100}}) != -1 {
		t.Error("growing free space should give -1")
	}
}

func createItem(t *testing.T, h http.Handler, user, tok, id string, size int64) int {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"id": id, "kind": "file", "meta": []byte("m"), "size": size, "chunks": 1, "body": []byte("c")})
	return do(t, h, req{method: "POST", path: "/api/items", user: user, token: tok, body: body}).Code
}

func TestStorageLimits(t *testing.T) {
	h, _ := newTestServer(t)
	setupVault(t, h, "ada", token(1))
	setupVault(t, h, "admin", token(9))

	// only admins can see or change them
	if w := do(t, h, req{method: "GET", path: "/api/admin/storage", user: "ada"}); w.Code != 403 {
		t.Errorf("non-admin GET: %d", w.Code)
	}
	set := func(l Limits) int {
		b, _ := json.Marshal(l)
		return do(t, h, req{method: "PUT", path: "/api/admin/storage", user: "admin", body: b}).Code
	}
	if c := set(Limits{MaxFileBytes: 10 << 20}); c != 200 {
		t.Fatalf("admin PUT: %d", c)
	}
	b, _ := json.Marshal(Limits{MaxFileBytes: 10 << 20})
	if w := do(t, h, req{method: "PUT", path: "/api/admin/storage", user: "ada", body: b}); w.Code != 403 {
		t.Errorf("non-admin PUT: %d", w.Code)
	}
	if c := set(Limits{MaxFileBytes: 100}); c != 400 {
		t.Errorf("max file under 1 MiB accepted: %d", c)
	}

	// largest file
	if c := createItem(t, h, "ada", token(1), "aaaaaaaaaaaaaaaaaaaaaaaaaa", 11<<20); c != 413 {
		t.Errorf("file over max: %d, want 413", c)
	}
	// default quota, applied at once
	set(Limits{MaxFileBytes: 10 << 20, QuotaBytes: 5 << 20})
	if c := createItem(t, h, "ada", token(1), "bbbbbbbbbbbbbbbbbbbbbbbbbb", 4<<20); c != 201 {
		t.Fatalf("within quota: %d", c)
	}
	if c := createItem(t, h, "ada", token(1), "cccccccccccccccccccccccccc", 2<<20); c != 507 {
		t.Errorf("over quota: %d, want 507", c)
	}
	// a personal allowance overrides the default
	q := int64(0)
	qb, _ := json.Marshal(map[string]any{"quota": q})
	if w := do(t, h, req{method: "PUT", path: "/api/admin/users/ada/quota", user: "admin", body: qb}); w.Code != 200 {
		t.Fatalf("set user quota: %d %s", w.Code, w.Body)
	}
	if c := createItem(t, h, "ada", token(1), "cccccccccccccccccccccccccc", 2<<20); c != 201 {
		t.Errorf("unlimited override: %d", c)
	}
	var me struct{ QuotaBytes int64 }
	json.Unmarshal(do(t, h, req{method: "GET", path: "/api/me", user: "ada"}).Body.Bytes(), &me)
	if me.QuotaBytes != 0 {
		t.Errorf("me quota = %d, want 0 (unlimited)", me.QuotaBytes)
	}
	// total cap across everyone
	set(Limits{MaxFileBytes: 10 << 20, TotalBytes: 7 << 20})
	if c := createItem(t, h, "admin", token(9), "dddddddddddddddddddddddddd", 2<<20); c != 507 {
		t.Errorf("over total cap: %d, want 507", c)
	}
	// unknown person
	if w := do(t, h, req{method: "PUT", path: "/api/admin/users/nobody/quota", user: "admin", body: qb}); w.Code != 404 {
		t.Errorf("unknown user: %d", w.Code)
	}
	var view storageView
	json.Unmarshal(do(t, h, req{method: "GET", path: "/api/admin/storage", user: "admin"}).Body.Bytes(), &view)
	if len(view.Usage) != 2 || view.Usage[0].User != "ada" || view.Usage[0].Quota == nil {
		t.Errorf("usage: %+v", view.Usage)
	}
}

func bearer(id string, auth byte) string {
	return "Bearer lgt_" + id + "_" + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{auth}, 32))
}

func TestAPITokens(t *testing.T) {
	h, _ := newTestServer(t)
	setupVault(t, h, "ada", token(1))
	mk := func(id string, auth byte, write bool, kinds []string) int {
		b, _ := json.Marshal(map[string]any{"id": id, "name": "cli " + id, "canWrite": write, "kinds": kinds,
			"auth": base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{auth}, 32)), "wrapped": "wrappedkey"})
		return do(t, h, req{method: "POST", path: "/api/tokens", user: "ada", token: token(1), body: b}).Code
	}
	// making a token needs the unlocked vault
	b, _ := json.Marshal(map[string]any{"id": "aaaaaaaaaaaa", "name": "x", "kinds": []string{"code"}, "auth": token(5), "wrapped": "w"})
	if w := do(t, h, req{method: "POST", path: "/api/tokens", user: "ada", body: b}); w.Code != 403 {
		t.Errorf("create without vault token: %d", w.Code)
	}
	if c := mk("aaaaaaaaaaaa", 5, true, []string{"code", "file"}); c != 201 {
		t.Fatalf("create rw token: %d", c)
	}
	if c := mk("bbbbbbbbbbbb", 6, false, []string{"code"}); c != 201 {
		t.Fatalf("create ro token: %d", c)
	}
	rw, ro := bearer("aaaaaaaaaaaa", 5), bearer("bbbbbbbbbbbb", 6)
	api := func(method, path, auth string, body []byte) *httptest.ResponseRecorder {
		return do(t, h, req{method: method, path: path, body: body, noFetch: true, header: map[string]string{"Authorization": auth}})
	}

	var info map[string]any
	w := api("GET", "/api/token", rw, nil)
	json.Unmarshal(w.Body.Bytes(), &info)
	if w.Code != 200 || info["user"] != "ada" || info["wrapped"] != "wrappedkey" {
		t.Fatalf("whoami: %d %s", w.Code, w.Body)
	}
	if w := api("GET", "/api/token", bearer("aaaaaaaaaaaa", 7), nil); w.Code != 401 {
		t.Errorf("wrong secret: %d", w.Code)
	}
	if w := api("GET", "/api/token", "Bearer nonsense", nil); w.Code != 401 {
		t.Errorf("garbage token: %d", w.Code)
	}
	// write a snippet with the rw token, no CSRF header needed for API clients
	item := func(id, kind string) []byte {
		b, _ := json.Marshal(map[string]any{"id": id, "kind": kind, "meta": []byte("m"), "size": 1, "chunks": 1, "body": []byte("c")})
		return b
	}
	if w := api("POST", "/api/items", rw, item("cccccccccccccccccccccccccc", "code")); w.Code != 201 {
		t.Fatalf("rw create: %d %s", w.Code, w.Body)
	}
	if w := api("POST", "/api/items", rw, item("dddddddddddddddddddddddddd", "note")); w.Code != 403 {
		t.Errorf("kind outside token: %d", w.Code)
	}
	if w := api("POST", "/api/items", ro, item("eeeeeeeeeeeeeeeeeeeeeeeeee", "code")); w.Code != 403 {
		t.Errorf("read-only write: %d", w.Code)
	}
	if w := api("GET", "/api/items/cccccccccccccccccccccccccc/chunks/0", ro, nil); w.Code != 200 {
		t.Errorf("ro read: %d", w.Code)
	}
	// a browser-made note is invisible to a code-only token
	b, _ = json.Marshal(map[string]any{"id": "ffffffffffffffffffffffffff", "kind": "note", "meta": []byte("m"), "size": 1, "chunks": 1, "body": []byte("c")})
	do(t, h, req{method: "POST", path: "/api/items", user: "ada", token: token(1), body: b})
	var list struct{ Items []store.Item }
	json.Unmarshal(api("GET", "/api/items", ro, nil).Body.Bytes(), &list)
	if len(list.Items) != 1 || list.Items[0].Kind != "code" {
		t.Errorf("token list should hold only code: %+v", list.Items)
	}
	if w := api("GET", "/api/items/ffffffffffffffffffffffffff", ro, nil); w.Code != 404 {
		t.Errorf("token reading a note: %d", w.Code)
	}
	// tokens can't manage tokens, the vault, or admin settings
	for _, p := range [][2]string{{"GET", "/api/tokens"}, {"PUT", "/api/vault"}, {"GET", "/api/admin/storage"}, {"PUT", "/api/profile/prefs"}, {"GET", "/"}} {
		if w := api(p[0], p[1], rw, []byte("{}")); w.Code != 403 {
			t.Errorf("token on %s %s: %d", p[0], p[1], w.Code)
		}
	}
	// edit: make the ro token cover notes too
	b, _ = json.Marshal(map[string]any{"name": "renamed", "canWrite": false, "kinds": []string{"code", "note"}})
	if w := do(t, h, req{method: "PATCH", path: "/api/tokens/bbbbbbbbbbbb", user: "ada", token: token(1), body: b}); w.Code != 200 {
		t.Fatalf("edit: %d %s", w.Code, w.Body)
	}
	if w := api("GET", "/api/items/ffffffffffffffffffffffffff", ro, nil); w.Code != 200 {
		t.Errorf("after edit, note visible: %d", w.Code)
	}
	// rotate: old secret stops, new one works
	b, _ = json.Marshal(map[string]any{"auth": base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{8}, 32)), "wrapped": "new"})
	if w := do(t, h, req{method: "POST", path: "/api/tokens/aaaaaaaaaaaa/rotate", user: "ada", token: token(1), body: b}); w.Code != 200 {
		t.Fatalf("rotate: %d", w.Code)
	}
	if w := api("GET", "/api/token", rw, nil); w.Code != 401 {
		t.Errorf("old secret after rotate: %d", w.Code)
	}
	if w := api("GET", "/api/token", bearer("aaaaaaaaaaaa", 8), nil); w.Code != 200 {
		t.Errorf("new secret after rotate: %d", w.Code)
	}
	// revoke
	if w := do(t, h, req{method: "DELETE", path: "/api/tokens/aaaaaaaaaaaa", user: "ada", token: token(1)}); w.Code != 204 {
		t.Fatalf("revoke: %d", w.Code)
	}
	if w := api("GET", "/api/token", bearer("aaaaaaaaaaaa", 8), nil); w.Code != 401 {
		t.Errorf("revoked token still works: %d", w.Code)
	}
	var tl struct{ Tokens []tokenView }
	json.Unmarshal(do(t, h, req{method: "GET", path: "/api/tokens", user: "ada", token: token(1)}).Body.Bytes(), &tl)
	if len(tl.Tokens) != 2 || tl.Tokens[1].Status != "revoked" {
		t.Errorf("token list: %+v", tl.Tokens)
	}
	// someone else's SSO session can't touch ada's token
	setupVault(t, h, "bob", token(2))
	if w := do(t, h, req{method: "DELETE", path: "/api/tokens/bbbbbbbbbbbb", user: "bob", token: token(2)}); w.Code != 404 {
		t.Errorf("bob revoking ada's token: %d", w.Code)
	}
	// resetting the vault revokes every token
	do(t, h, req{method: "POST", path: "/api/vault/reset", user: "ada", body: []byte(`{"confirm":"DELETE EVERYTHING"}`)})
	if w := api("GET", "/api/token", ro, nil); w.Code != 401 {
		t.Errorf("token after vault reset: %d", w.Code)
	}
}

func TestProfileFromSSO(t *testing.T) {
	h, _ := newTestServer(t)
	w := do(t, h, req{method: "GET", path: "/api/me", user: "ada", header: map[string]string{"X-authentik-name": "Ada L", "X-authentik-email": "a@example.com"}})
	var me map[string]any
	json.Unmarshal(w.Body.Bytes(), &me)
	if me["displayName"] != "Ada L" || me["email"] != "a@example.com" {
		t.Errorf("profile: %v", me)
	}
	if w := do(t, h, req{method: "PUT", path: "/api/profile/prefs", user: "ada", body: []byte(`{"prefs":{"skin":"nord"}}`)}); w.Code != 204 {
		t.Errorf("prefs: %d", w.Code)
	}
	json.Unmarshal(do(t, h, req{method: "GET", path: "/api/me", user: "ada"}).Body.Bytes(), &me)
	if p, _ := me["prefs"].(map[string]any); p["skin"] != "nord" {
		t.Errorf("prefs back: %v", me["prefs"])
	}
}

func TestInstallFilesWithoutSignIn(t *testing.T) {
	h, _ := newTestServer(t)
	for path, ct := range map[string]string{"/manifest.webmanifest": "application/manifest+json", "/apple-touch-icon.png": "image/png", "/icon-512.png": "image/png", "/icon-monochrome-512.png": "image/png", "/screenshots/phone-home.png": "image/png"} {
		w := do(t, h, req{method: "GET", path: path, noSecret: true})
		if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), ct) {
			t.Errorf("%s: %d %q", path, w.Code, w.Header().Get("Content-Type"))
		}
	}
	if w := do(t, h, req{method: "GET", path: "/screenshots/../index.html", noSecret: true}); w.Code == 200 && strings.Contains(w.Body.String(), "<html") {
		t.Error("screenshots path escaped to the page")
	}
	// everything else still needs the proxy and a user
	if w := do(t, h, req{method: "GET", path: "/index.html", noSecret: true}); w.Code != 403 {
		t.Errorf("index.html without proxy secret: %d", w.Code)
	}
}
