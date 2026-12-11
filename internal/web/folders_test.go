package web

import (
	"encoding/json"
	"strings"
	"testing"

	"lugger/internal/store"
)

// fid is a valid id (26 base32 letters) for folder n.
func fid(n int) string { return "folder" + strings.Repeat(string(rune('a'+n%26)), 20) }


func TestFolders(t *testing.T) {
	h, srv := newTestServer(t)
	setupVault(t, h, "ada", token(1))
	setupVault(t, h, "bob", token(2))
	ada := func(method, path string, body any) (int, []byte) {
		var b []byte
		if body != nil {
			b, _ = json.Marshal(body)
		}
		w := do(t, h, req{method: method, path: path, user: "ada", token: token(1), body: b})
		return w.Code, w.Body.Bytes()
	}
	mk := func(id, parent string) int {
		c, _ := ada("POST", "/api/folders", map[string]any{"id": id, "parent": parent, "meta": []byte("name")})
		return c
	}
	// a/b/c
	if c := mk(fid(1), ""); c != 201 {
		t.Fatalf("create a: %d", c)
	}
	if c := mk(fid(2), fid(1)); c != 201 {
		t.Fatalf("create b: %d", c)
	}
	if c := mk(fid(3), fid(2)); c != 201 {
		t.Fatalf("create c: %d", c)
	}
	if c := mk(fid(1), ""); c != 409 {
		t.Errorf("duplicate id: got %d, want 409", c)
	}
	if c := mk(fid(9), fid(8)); c != 400 {
		t.Errorf("missing parent: got %d, want 400", c)
	}
	// bob can't see or use ada's folders
	b, _ := json.Marshal(map[string]any{"id": fid(10), "parent": fid(1), "meta": []byte("x")})
	if w := do(t, h, req{method: "POST", path: "/api/folders", user: "bob", token: token(2), body: b}); w.Code != 400 {
		t.Errorf("bob nesting in ada's folder: got %d, want 400", w.Code)
	}
	var bl struct{ Folders []store.Folder }
	json.Unmarshal(do(t, h, req{method: "GET", path: "/api/folders", user: "bob", token: token(2)}).Body.Bytes(), &bl)
	if len(bl.Folders) != 0 {
		t.Errorf("bob sees %d folders", len(bl.Folders))
	}

	// no cycles: a can't go into c, or into itself
	if c, _ := ada("PATCH", "/api/folders/"+fid(1), map[string]any{"parent": fid(3)}); c != 400 {
		t.Errorf("move into descendant: got %d, want 400", c)
	}
	if c, _ := ada("PATCH", "/api/folders/"+fid(1), map[string]any{"parent": fid(1)}); c != 400 {
		t.Errorf("move into itself: got %d, want 400", c)
	}
	// rename and move c to the top
	if c, body := ada("PATCH", "/api/folders/"+fid(3), map[string]any{"parent": "", "meta": []byte("new")}); c != 200 {
		t.Errorf("move to top: %d %s", c, body)
	}

	// a file in b, a file in c, and one at the top
	file := func(id, folder string) int {
		c, _ := ada("POST", "/api/items", map[string]any{"id": id, "kind": "file", "meta": []byte("m"), "size": 3, "chunks": 1, "body": []byte("abc"), "folder": folder})
		return c
	}
	if c := file("fileinbqqqqqqqqqqqqqqqqqqq", fid(2)); c != 201 {
		t.Fatalf("file in b: %d", c)
	}
	if c := file("fileincqqqqqqqqqqqqqqqqqqq", fid(3)); c != 201 {
		t.Fatalf("file in c: %d", c)
	}
	if c := file("filetopqqqqqqqqqqqqqqqqqqq", ""); c != 201 {
		t.Fatalf("file at top: %d", c)
	}
	if c := file("filebadqqqqqqqqqqqqqqqqqqq", fid(77)); c != 400 {
		t.Errorf("file in missing folder: got %d, want 400", c)
	}
	if c, _ := ada("POST", "/api/items", map[string]any{"id": "codeinfolderqqqqqqqqqqqqqq", "kind": "code", "meta": []byte("m"), "size": 1, "chunks": 1, "body": []byte("x"), "folder": fid(1)}); c != 400 {
		t.Errorf("snippet in folder: got %d, want 400", c)
	}
	// move the top file into a, then back
	if c, body := ada("PATCH", "/api/items/filetopqqqqqqqqqqqqqqqqqqq", map[string]any{"folder": fid(1)}); c != 200 || !json.Valid(body) {
		t.Fatalf("move file: %d %s", c, body)
	} else {
		var it store.Item
		json.Unmarshal(body, &it)
		if it.Folder != fid(1) {
			t.Errorf("moved file folder = %q", it.Folder)
		}
	}
	if c, _ := ada("PATCH", "/api/items/filetopqqqqqqqqqqqqqqqqqqq", map[string]any{"folder": fid(20)}); c != 400 {
		t.Errorf("move to missing folder: got %d, want 400", c)
	}

	// deleting a takes b, the file in b and the file moved into a; c (moved out) and its file stay
	c, body := ada("DELETE", "/api/folders/"+fid(1), nil)
	var res map[string]int
	json.Unmarshal(body, &res)
	if c != 200 || res["folders"] != 2 || res["files"] != 2 {
		t.Fatalf("delete a: %d %s", c, body)
	}
	if srv.blobs.Has("fileinbqqqqqqqqqqqqqqqqqqq", 1) {
		t.Error("deleted file's chunks are still on disk")
	}
	var fl struct{ Folders []store.Folder }
	_, body = ada("GET", "/api/folders", nil)
	json.Unmarshal(body, &fl)
	if len(fl.Folders) != 1 || fl.Folders[0].ID != fid(3) {
		t.Errorf("folders left: %+v", fl.Folders)
	}
	var il struct{ Items []store.Item }
	_, body = ada("GET", "/api/items?kind=file", nil)
	json.Unmarshal(body, &il)
	if len(il.Items) != 1 || il.Items[0].Folder != fid(3) {
		t.Errorf("files left: %+v", il.Items)
	}
}
