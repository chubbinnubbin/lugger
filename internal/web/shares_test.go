package web

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func makeShare(t *testing.T, h http.Handler, id string, fields map[string]any) int {
	t.Helper()
	b := map[string]any{"id": id, "kind": "file", "meta": []byte("sm"), "ownerMeta": []byte("om"), "size": 6, "chunks": 1,
		"body": []byte("cipher"), "expires": time.Now().Add(time.Hour).UnixMilli()}
	for k, v := range fields {
		if v == nil {
			delete(b, k)
		} else {
			b[k] = v
		}
	}
	body, _ := json.Marshal(b)
	return do(t, h, req{method: "POST", path: "/api/shares", user: "ada", token: token(1), body: body}).Code
}

// public requests: through the proxy, no user, no vault token.
func public(t *testing.T, h http.Handler, method, path string) *httptest.ResponseRecorder {
	t.Helper()
	return do(t, h, req{method: method, path: path})
}

func openTicket(t *testing.T, h http.Handler, id string) (string, int) {
	t.Helper()
	w := public(t, h, "POST", "/api/s/"+id+"/open")
	var r struct{ Ticket string }
	json.Unmarshal(w.Body.Bytes(), &r)
	return r.Ticket, w.Code
}

func TestShareLinks(t *testing.T) {
	h, srv := newTestServer(t)
	setupVault(t, h, "ada", token(1))
	id := "shareaaaaaaaaaaaaaaaaaaaaa"

	if c := makeShare(t, h, id, map[string]any{"maxDownloads": 2}); c != 201 {
		t.Fatalf("create: %d", c)
	}
	// The public view has no owner data.
	w := public(t, h, "GET", "/api/s/"+id)
	if w.Code != 200 || strings.Contains(w.Body.String(), "ownerMeta") || strings.Contains(w.Body.String(), "ada") {
		t.Fatalf("public info: %d %s", w.Code, w.Body)
	}
	// The page and its files open without sign-in, but still only through the proxy.
	if w := public(t, h, "GET", "/s/"+id); w.Code != 200 || !strings.Contains(w.Body.String(), "<html") || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("share page: %d", w.Code)
	}
	if w := do(t, h, req{method: "GET", path: "/s/" + id, noSecret: true}); w.Code != 403 {
		t.Errorf("share page without proxy secret: %d", w.Code)
	}
	if w := public(t, h, "GET", "/assets/../index.html"); w.Code == 200 && strings.Contains(w.Body.String(), "<html") {
		t.Error("assets path escaped to the app page")
	}
	// Chunks need a ticket.
	if w := public(t, h, "GET", "/api/s/"+id+"/chunks/0"); w.Code != 403 {
		t.Errorf("chunk without ticket: %d", w.Code)
	}
	// Opening needs the same-site header (a link in another site can't use it up).
	if w := do(t, h, req{method: "POST", path: "/api/s/" + id + "/open", noFetch: true}); w.Code != 403 {
		t.Errorf("open without fetch header: %d", w.Code)
	}
	t1, c := openTicket(t, h, id)
	if c != 200 || t1 == "" {
		t.Fatalf("open 1: %d", c)
	}
	if w := public(t, h, "GET", "/api/s/"+id+"/chunks/0?t="+t1); w.Code != 200 || w.Body.String() != "cipher" {
		t.Fatalf("chunk: %d %q", w.Code, w.Body)
	}
	if w := public(t, h, "GET", "/api/s/"+id+"/chunks/1?t="+t1); w.Code != 404 {
		t.Errorf("chunk past the end: %d", w.Code)
	}
	if _, c := openTicket(t, h, id); c != 200 {
		t.Fatalf("open 2: %d", c)
	}
	// Used up: no more opens, and the info says so; a ticket already given still finishes.
	if _, c := openTicket(t, h, id); c != 410 {
		t.Errorf("open 3: %d, want 410", c)
	}
	if w := public(t, h, "GET", "/api/s/"+id); w.Code != 410 || !strings.Contains(w.Body.String(), "used_up") {
		t.Errorf("info after used up: %d %s", w.Code, w.Body)
	}
	if w := public(t, h, "GET", "/api/s/"+id+"/chunks/0?t="+t1); w.Code != 200 {
		t.Errorf("ticket after used up: %d", w.Code)
	}

	// The owner's list shows it with the count; another user's doesn't.
	var list struct {
		Shares []struct {
			ID        string
			Downloads int
			OwnerMeta []byte
		}
	}
	json.Unmarshal(do(t, h, req{method: "GET", path: "/api/shares", user: "ada", token: token(1)}).Body.Bytes(), &list)
	if len(list.Shares) != 1 || list.Shares[0].Downloads != 2 || string(list.Shares[0].OwnerMeta) != "om" {
		t.Errorf("owner list: %+v", list)
	}
	setupVault(t, h, "bob", token(2))
	if w := do(t, h, req{method: "DELETE", path: "/api/shares/" + id, user: "bob", token: token(2)}); w.Code != 404 {
		t.Errorf("bob deleting ada's share: %d", w.Code)
	}

	// Shares count toward storage.
	var me map[string]any
	json.Unmarshal(do(t, h, req{method: "GET", path: "/api/me", user: "ada", token: token(1)}).Body.Bytes(), &me)
	if used, _ := me["usedBytes"].(float64); used < 6 {
		t.Errorf("share not counted in storage: %v", me["usedBytes"])
	}

	// Ids are one namespace with items, both ways.
	if c := createItem(t, h, "ada", token(1), id, 1); c != 409 {
		t.Errorf("item reusing a share id: %d", c)
	}
	item := "itemaaaaaaaaaaaaaaaaaaaaaa"
	createItem(t, h, "ada", token(1), item, 1)
	if c := makeShare(t, h, item, nil); c != 409 {
		t.Errorf("share reusing an item id: %d", c)
	}

	// Deleting stops it at once, tickets included.
	if w := do(t, h, req{method: "DELETE", path: "/api/shares/" + id, user: "ada", token: token(1)}); w.Code != 204 {
		t.Fatalf("delete: %d", w.Code)
	}
	if w := public(t, h, "GET", "/api/s/"+id); w.Code != 404 {
		t.Errorf("info after delete: %d", w.Code)
	}
	if w := public(t, h, "GET", "/api/s/"+id+"/chunks/0?t="+t1); w.Code == 200 {
		t.Error("ticket still works after delete")
	}

	// Expiry: a share past its time is gone for visitors and pruned with its chunks.
	exp := "sharebbbbbbbbbbbbbbbbbbbbb"
	if c := makeShare(t, h, exp, nil); c != 201 {
		t.Fatalf("create 2: %d", c)
	}
	later := time.Now().Add(2 * time.Hour)
	srv.pruneShares(context.Background(), later.Add(ticketLife))
	if w := public(t, h, "GET", "/api/s/"+exp); w.Code != 404 {
		t.Errorf("expired share after prune: %d", w.Code)
	}
	if _, err := srv.blobs.Open(exp, 0); err == nil {
		t.Error("expired share's chunk not deleted")
	}
}

func TestShareRules(t *testing.T) {
	h, _ := newTestServer(t)
	setupVault(t, h, "ada", token(1))
	n := 0
	next := func() string {
		n++
		return "rulesaaaaaaaaaaaaaaaaaaa" + string(rune('a'+n/26)) + string(rune('a'+n%26))
	}
	for name, f := range map[string]map[string]any{
		"past expiry":        {"expires": time.Now().Add(-time.Minute).UnixMilli()},
		"over 30 days":       {"expires": time.Now().Add(40 * 24 * time.Hour).UnixMilli()},
		"too many downloads": {"maxDownloads": 5000},
		"negative downloads": {"maxDownloads": -1},
		"no owner copy":      {"ownerMeta": nil},
		"bad kind":           {"kind": "folder"},
		"body with 2 chunks": {"chunks": 2},
		"no meta":            {"meta": nil},
	} {
		if c := makeShare(t, h, next(), f); c != 400 {
			t.Errorf("%s: %d, want 400", name, c)
		}
	}
	// Needs the unlocked vault, and a person on the page (not an API token).
	body, _ := json.Marshal(map[string]any{"id": next(), "kind": "file", "meta": []byte("m"), "ownerMeta": []byte("o"), "size": 1, "chunks": 1, "body": []byte("c"), "expires": time.Now().Add(time.Hour).UnixMilli()})
	if w := do(t, h, req{method: "POST", path: "/api/shares", user: "ada", body: body}); w.Code != 403 {
		t.Errorf("without vault token: %d", w.Code)
	}
	b, _ := json.Marshal(map[string]any{"id": "tokaaaaaaaaa", "name": "cli", "canWrite": true, "kinds": []string{"file"}, "auth": token(5), "wrapped": "w"})
	if w := do(t, h, req{method: "POST", path: "/api/tokens", user: "ada", token: token(1), body: b}); w.Code != 201 {
		t.Fatalf("token: %d %s", w.Code, w.Body)
	}
	if w := do(t, h, req{method: "POST", path: "/api/shares", body: body, noFetch: true, header: map[string]string{"Authorization": bearer("tokaaaaaaaaa", 5)}}); w.Code != 403 {
		t.Errorf("with API token: %d %s", w.Code, w.Body)
	}
	if w := do(t, h, req{method: "GET", path: "/api/shares", noFetch: true, header: map[string]string{"Authorization": bearer("tokaaaaaaaaa", 5)}}); w.Code != 403 {
		t.Errorf("list with API token: %d", w.Code)
	}
	// Chunked: hidden until complete, and complete needs every chunk.
	id := next()
	if c := makeShare(t, h, id, map[string]any{"body": nil, "chunks": 2, "size": 10}); c != 201 {
		t.Fatalf("chunked create: %d", c)
	}
	if w := public(t, h, "GET", "/api/s/"+id); w.Code != 404 {
		t.Errorf("incomplete share visible: %d", w.Code)
	}
	if w := do(t, h, req{method: "POST", path: "/api/shares/" + id + "/complete", user: "ada", token: token(1)}); w.Code != 409 {
		t.Errorf("complete with missing chunks: %d", w.Code)
	}
	for _, c := range []string{"0", "1"} {
		if w := do(t, h, req{method: "PUT", path: "/api/shares/" + id + "/chunks/" + c, user: "ada", token: token(1), body: []byte("p" + c)}); w.Code != 204 {
			t.Fatalf("chunk %s: %d %s", c, w.Code, w.Body)
		}
	}
	if w := do(t, h, req{method: "POST", path: "/api/shares/" + id + "/complete", user: "ada", token: token(1)}); w.Code != 200 {
		t.Fatalf("complete: %d %s", w.Code, w.Body)
	}
	if w := public(t, h, "GET", "/api/s/"+id); w.Code != 200 {
		t.Errorf("complete share: %d", w.Code)
	}
}
