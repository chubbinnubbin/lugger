package web

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"lugger/internal/blobs"
	"lugger/internal/store"
)

const (
	// ChunkPlain is the browser's plaintext chunk size; ChunkMax allows for the IV and tag.
	ChunkPlain = 4 << 20
	ChunkMax   = ChunkPlain + 1024
	metaMax    = 16 << 10
	vaultMax   = 8 << 10
)

var kinds = map[string]bool{"clip": true, "code": true, "note": true, "file": true}

func decodeToken(s string) ([]byte, error) {
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(s, "="))
	if err != nil || len(b) != 32 {
		return nil, errors.New("bad token")
	}
	return b, nil
}

// ---- me and vault ----

func (s *Server) me(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	var vault json.RawMessage
	if u.Vault != "" {
		vault = json.RawMessage(u.Vault)
	}
	used, err := s.store.UsedBytes(r.Context(), u.Name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	l := s.lim()
	prof, _ := s.store.GetProfile(r.Context(), u.Name)
	if prof == nil {
		prof = &store.Profile{}
	}
	var prefs json.RawMessage
	if prof.Prefs != "" {
		prefs = json.RawMessage(prof.Prefs)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"displayName":  prof.DisplayName,
		"email":        prof.Email,
		"prefs":        prefs,
		"user":         u.Name,
		"vault":        vault,
		"admin":        s.cfg.IsAdmin(u.Name),
		"version":      s.Version,
		"notes":        latestNotes(),
		"chunkPlain":   ChunkPlain,
		"maxFileBytes": l.MaxFileBytes,
		"quotaBytes":   s.quotaFor(r.Context(), u.Name),
		"usedBytes":    used,
	})
}

type vaultReq struct {
	Vault json.RawMessage `json:"vault"`
	Token string          `json:"token,omitempty"` // only when creating
}

// putVault creates the vault (first visit) or re-wraps it under a new passphrase.
func (s *Server) putVault(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	var req vaultReq
	if !readJSON(w, r, vaultMax, &req) {
		return
	}
	var probe map[string]any
	if len(req.Vault) == 0 || json.Unmarshal(req.Vault, &probe) != nil || probe == nil {
		errJSON(w, http.StatusBadRequest, "bad_vault")
		return
	}
	compact, _ := json.Marshal(probe)
	if u.Vault == "" {
		tok, err := decodeToken(req.Token)
		if err != nil {
			errJSON(w, http.StatusBadRequest, "bad_token")
			return
		}
		if err := s.store.CreateVault(r.Context(), u.Name, string(compact), tok); err != nil {
			s.fail(w, r, err)
			return
		}
		s.audit(r, "vault.create", "", "")
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	// Changing the passphrase needs the vault token, i.e. a browser that has the key unlocked.
	tok, err := decodeToken(r.Header.Get("X-Vault-Token"))
	if err != nil || !u.TokenOK(tok) {
		errJSON(w, http.StatusForbidden, "vault_locked")
		return
	}
	if err := s.store.ReplaceVault(r.Context(), u.Name, string(compact)); err != nil {
		s.fail(w, r, err)
		return
	}
	s.audit(r, "vault.passphrase", "", "")
	s.hub.Publish(u.Name, Event{Op: "vault"})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// resetVault deletes everything the user stored. Needed when both passphrase and recovery key are lost.
func (s *Server) resetVault(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	var req struct {
		Confirm string `json:"confirm"`
	}
	if !readJSON(w, r, 1024, &req) {
		return
	}
	if req.Confirm != "DELETE EVERYTHING" {
		errJSON(w, http.StatusBadRequest, "confirm")
		return
	}
	ids, err := s.store.ResetUser(r.Context(), u.Name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	for _, id := range ids {
		s.blobs.Delete(id)
	}
	s.store.RevokeAllTokens(r.Context(), u.Name) // their wrapped key is for the old vault
	s.audit(r, "vault.reset", "", fmt.Sprintf("%d items deleted", len(ids)))
	s.hub.Publish(u.Name, Event{Op: "reset"})
	writeJSON(w, http.StatusOK, map[string]int{"deleted": len(ids)})
}

// ---- items ----

func (s *Server) listItems(w http.ResponseWriter, r *http.Request) {
	kind := r.URL.Query().Get("kind")
	if kind != "" && !kinds[kind] {
		errJSON(w, http.StatusBadRequest, "bad_kind")
		return
	}
	if kind != "" && !s.kindOK(r, kind) {
		errJSON(w, http.StatusForbidden, "kind_not_allowed")
		return
	}
	items, err := s.store.ListItems(r.Context(), userOf(r).Name, kind)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if t := tokenOf(r); t != nil && kind == "" {
		kept := items[:0]
		for _, it := range items {
			if t.AllowsKind(it.Kind) {
				kept = append(kept, it)
			}
		}
		items = kept
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) getItem(w http.ResponseWriter, r *http.Request) {
	it, err := s.store.GetItem(r.Context(), userOf(r).Name, r.PathValue("id"))
	if err == nil && !s.kindOK(r, it.Kind) {
		err = store.ErrNotFound
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, it)
}

type createReq struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	Meta   []byte `json:"meta"`
	Size   int64  `json:"size"`
	Chunks int    `json:"chunks"`
	Pinned bool   `json:"pinned"`
	Folder string `json:"folder,omitempty"` // files only
	Body   []byte `json:"body,omitempty"`   // whole ciphertext when chunks == 1, so small items take one request
}

func (s *Server) createItem(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	var req createReq
	if !readJSON(w, r, ChunkMax*2, &req) {
		return
	}
	maxFile := s.lim().MaxFileBytes
	maxChunks := int(maxFile/ChunkPlain) + 1
	switch {
	case !blobs.ValidID(req.ID), !kinds[req.Kind], len(req.Meta) == 0, len(req.Meta) > metaMax,
		req.Size < 0, req.Chunks < 1, req.Chunks > maxChunks,
		len(req.Body) > ChunkMax, len(req.Body) > 0 && req.Chunks != 1,
		(req.Kind == "code" || req.Kind == "note") && req.Chunks != 1,
		req.Folder != "" && req.Kind != "file":
		errJSON(w, http.StatusBadRequest, "bad_item")
		return
	}
	if !s.kindOK(r, req.Kind) {
		errJSON(w, http.StatusForbidden, "kind_not_allowed")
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
	if err := s.store.CheckFolder(r.Context(), u.Name, req.Folder); err != nil {
		s.fail(w, r, err)
		return
	}
	// The row goes in first (incomplete), so an id that is already taken never has its blob touched.
	it := &store.Item{ID: req.ID, Kind: req.Kind, Meta: req.Meta, Size: req.Size, Chunks: req.Chunks, Pinned: req.Pinned, Folder: req.Folder}
	if err := s.store.CreateItem(r.Context(), u.Name, it); err != nil {
		s.fail(w, r, err)
		return
	}
	if len(req.Body) > 0 {
		if _, err := s.blobs.Write(req.ID, 0, bytes.NewReader(req.Body), ChunkMax); err != nil {
			s.store.DeleteItem(r.Context(), u.Name, req.ID)
			s.blobs.Delete(req.ID)
			s.fail(w, r, err)
			return
		}
		if err := s.store.CompleteItem(r.Context(), u.Name, req.ID); err != nil {
			s.fail(w, r, err)
			return
		}
		it.Complete = true
	}
	if it.Complete {
		s.audit(r, "item.create", it.ID, it.Kind)
		s.hub.Publish(u.Name, Event{Op: "upsert", ID: it.ID, Kind: it.Kind})
	}
	writeJSON(w, http.StatusCreated, it)
}

func chunkIndex(r *http.Request) (int, bool) {
	n, err := strconv.Atoi(r.PathValue("n"))
	return n, err == nil && n >= 0
}

func (s *Server) putChunk(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	it, err := s.store.GetItem(r.Context(), u.Name, r.PathValue("id"))
	if err == nil && !s.kindOK(r, it.Kind) {
		err = store.ErrNotFound
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	n, ok := chunkIndex(r)
	if !ok || n >= it.Chunks || it.Complete {
		errJSON(w, http.StatusBadRequest, "bad_chunk")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, ChunkMax)
	if _, err := s.blobs.Write(it.ID, n, r.Body, ChunkMax); err != nil {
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

func (s *Server) completeItem(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	it, err := s.store.GetItem(r.Context(), u.Name, r.PathValue("id"))
	if err == nil && !s.kindOK(r, it.Kind) {
		err = store.ErrNotFound
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if !s.blobs.Has(it.ID, it.Chunks) {
		errJSON(w, http.StatusConflict, "chunks_missing")
		return
	}
	if err := s.store.CompleteItem(r.Context(), u.Name, it.ID); err != nil && !errors.Is(err, store.ErrNotFound) {
		s.fail(w, r, err)
		return
	}
	s.audit(r, "item.create", it.ID, it.Kind)
	s.hub.Publish(u.Name, Event{Op: "upsert", ID: it.ID, Kind: it.Kind})
	it, _ = s.store.GetItem(r.Context(), u.Name, it.ID)
	writeJSON(w, http.StatusOK, it)
}

func (s *Server) getChunk(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	it, err := s.store.GetItem(r.Context(), u.Name, r.PathValue("id"))
	if err == nil && !s.kindOK(r, it.Kind) {
		err = store.ErrNotFound
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	n, ok := chunkIndex(r)
	if !ok || n >= it.Chunks || !it.Complete {
		errJSON(w, http.StatusNotFound, "not_found")
		return
	}
	f, err := s.blobs.Open(it.ID, n)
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
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("ETag", fmt.Sprintf(`"%s-%d-%d"`, it.ID, it.Rev, n))
	http.ServeContent(w, r, "", st.ModTime(), f)
}

type updateReq struct {
	Rev  int    `json:"rev"`
	Meta []byte `json:"meta"`
	Size *int64 `json:"size,omitempty"`
	Body []byte `json:"body,omitempty"`
}

func (s *Server) lockItem(id string) func() {
	m, _ := s.itemLocks.LoadOrStore(id, &sync.Mutex{})
	mu := m.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

// updateItem replaces meta, and for single-chunk items (code, notes, text clips) the body,
// if nobody else changed it since rev.
func (s *Server) updateItem(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	id := r.PathValue("id")
	var req updateReq
	if !readJSON(w, r, ChunkMax*2, &req) {
		return
	}
	if len(req.Meta) == 0 || len(req.Meta) > metaMax || len(req.Body) > ChunkMax || req.Rev < 1 {
		errJSON(w, http.StatusBadRequest, "bad_item")
		return
	}
	defer s.lockItem(id)()
	it, err := s.store.GetItem(r.Context(), u.Name, id)
	if err == nil && !s.kindOK(r, it.Kind) {
		err = store.ErrNotFound
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if it.Rev != req.Rev {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "changed_elsewhere", "item": it})
		return
	}
	size := it.Size
	var staged string
	if req.Body != nil {
		if it.Chunks != 1 || req.Size == nil || *req.Size < 0 || *req.Size > ChunkPlain {
			errJSON(w, http.StatusBadRequest, "bad_item")
			return
		}
		size = *req.Size
		if msg := s.roomFor(r, u.Name, size-it.Size); msg != "" && size > it.Size {
			errJSON(w, http.StatusInsufficientStorage, msg)
			return
		}
		if staged, err = s.blobs.Stage(id, req.Body); err != nil {
			s.fail(w, r, err)
			return
		}
	}
	updated, err := s.store.UpdateItem(r.Context(), u.Name, id, req.Rev, req.Meta, size, req.Body != nil)
	if err != nil {
		if staged != "" {
			s.blobs.Discard(staged)
		}
		s.fail(w, r, err)
		return
	}
	if staged != "" {
		if err := s.blobs.Commit(id, staged); err != nil {
			s.fail(w, r, err)
			return
		}
	}
	s.audit(r, "item.update", id, it.Kind)
	s.hub.Publish(u.Name, Event{Op: "upsert", ID: id, Kind: it.Kind})
	writeJSON(w, http.StatusOK, updated)
}

// patchItem pins/unpins an item and/or moves a file to another folder ("" = top level).
func (s *Server) patchItem(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	var req struct {
		Pinned *bool   `json:"pinned"`
		Folder *string `json:"folder"`
	}
	if !readJSON(w, r, 1024, &req) {
		return
	}
	if req.Pinned == nil && req.Folder == nil {
		errJSON(w, http.StatusBadRequest, "bad_request")
		return
	}
	id := r.PathValue("id")
	cur, err := s.store.GetItem(r.Context(), u.Name, id)
	if err != nil || !s.kindOK(r, cur.Kind) {
		s.fail(w, r, store.ErrNotFound)
		return
	}
	if req.Folder != nil && cur.Kind != "file" {
		errJSON(w, http.StatusBadRequest, "bad_folder")
		return
	}
	it := cur
	if req.Folder != nil && *req.Folder != cur.Folder {
		if it, err = s.store.MoveItem(r.Context(), u.Name, id, *req.Folder); err != nil {
			s.fail(w, r, err)
			return
		}
		s.audit(r, "item.move", id, *req.Folder)
	}
	if req.Pinned != nil {
		if it, err = s.store.SetPinned(r.Context(), u.Name, id, *req.Pinned); err != nil {
			s.fail(w, r, err)
			return
		}
		s.audit(r, "item.pin", it.ID, strconv.FormatBool(*req.Pinned))
	}
	s.hub.Publish(u.Name, Event{Op: "upsert", ID: it.ID, Kind: it.Kind})
	writeJSON(w, http.StatusOK, it)
}

func (s *Server) deleteItem(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	id := r.PathValue("id")
	it, err := s.store.GetItem(r.Context(), u.Name, id)
	if err == nil && !s.kindOK(r, it.Kind) {
		err = store.ErrNotFound
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if err := s.store.DeleteItem(r.Context(), u.Name, id); err != nil {
		s.fail(w, r, err)
		return
	}
	s.blobs.Delete(id)
	s.audit(r, "item.delete", id, it.Kind)
	s.hub.Publish(u.Name, Event{Op: "delete", ID: id, Kind: it.Kind})
	w.WriteHeader(http.StatusNoContent)
}

// clearItems deletes every unpinned item of one kind (Clipboard › Clear).
func (s *Server) clearItems(w http.ResponseWriter, r *http.Request) {
	u := userOf(r)
	kind := r.URL.Query().Get("kind")
	if !kinds[kind] {
		errJSON(w, http.StatusBadRequest, "bad_kind")
		return
	}
	if !s.kindOK(r, kind) {
		errJSON(w, http.StatusForbidden, "kind_not_allowed")
		return
	}
	ids, err := s.store.DeleteUnpinned(r.Context(), u.Name, kind)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	for _, id := range ids {
		s.blobs.Delete(id)
		s.hub.Publish(u.Name, Event{Op: "delete", ID: id, Kind: kind})
	}
	s.audit(r, "item.clear", "", fmt.Sprintf("%s: %d deleted", kind, len(ids)))
	writeJSON(w, http.StatusOK, map[string]int{"deleted": len(ids)})
}

func (s *Server) audit(r *http.Request, action, item, detail string) {
	user := userOf(r).Name
	if t := tokenOf(r); t != nil {
		detail = strings.TrimSpace("[token " + t.Name + " " + t.ID + "] " + detail)
	}
	if err := s.store.Audit(r.Context(), user, action, item, detail); err != nil {
		s.log.Error("audit write failed", "err", err)
	}
	s.log.Info("audit", "user", user, "action", action, "item", item, "detail", detail)
}
