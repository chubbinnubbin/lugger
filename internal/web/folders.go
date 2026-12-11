package web

import (
	"fmt"
	"net/http"

	"lugger/internal/blobs"
	"lugger/internal/store"
)

// Folders organise Files. Their names are encrypted like item meta (AAD ferry/meta/v1/<id>/folder);
// API tokens need the "file" kind to see or change them.

func (s *Server) foldersOK(w http.ResponseWriter, r *http.Request) bool {
	if !s.kindOK(r, "file") {
		errJSON(w, http.StatusForbidden, "kind_not_allowed")
		return false
	}
	return true
}

func (s *Server) listFolders(w http.ResponseWriter, r *http.Request) {
	if !s.foldersOK(w, r) {
		return
	}
	fs, err := s.store.ListFolders(r.Context(), userOf(r).Name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"folders": fs})
}

func (s *Server) createFolder(w http.ResponseWriter, r *http.Request) {
	if !s.foldersOK(w, r) {
		return
	}
	u := userOf(r)
	var req struct {
		ID     string `json:"id"`
		Parent string `json:"parent"`
		Meta   []byte `json:"meta"`
	}
	if !readJSON(w, r, metaMax*2, &req) {
		return
	}
	if !blobs.ValidID(req.ID) || len(req.Meta) == 0 || len(req.Meta) > metaMax || (req.Parent != "" && !blobs.ValidID(req.Parent)) {
		errJSON(w, http.StatusBadRequest, "bad_folder")
		return
	}
	f := &store.Folder{ID: req.ID, Parent: req.Parent, Meta: req.Meta}
	if err := s.store.CreateFolder(r.Context(), u.Name, f); err != nil {
		s.fail(w, r, err)
		return
	}
	s.audit(r, "folder.create", f.ID, f.Parent)
	s.hub.Publish(u.Name, Event{Op: "folders"})
	writeJSON(w, http.StatusCreated, f)
}

// patchFolder renames (meta) and/or moves (parent; "" = top level) a folder.
func (s *Server) patchFolder(w http.ResponseWriter, r *http.Request) {
	if !s.foldersOK(w, r) {
		return
	}
	u := userOf(r)
	var req struct {
		Meta   []byte  `json:"meta"`
		Parent *string `json:"parent"`
	}
	if !readJSON(w, r, metaMax*2, &req) {
		return
	}
	if (req.Meta == nil && req.Parent == nil) || len(req.Meta) > metaMax || (req.Meta != nil && len(req.Meta) == 0) ||
		(req.Parent != nil && *req.Parent != "" && !blobs.ValidID(*req.Parent)) {
		errJSON(w, http.StatusBadRequest, "bad_folder")
		return
	}
	f, err := s.store.UpdateFolder(r.Context(), u.Name, r.PathValue("id"), req.Meta, req.Parent)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	what := "rename"
	if req.Parent != nil {
		what = "move to " + *req.Parent
		if *req.Parent == "" {
			what = "move to top"
		}
	}
	s.audit(r, "folder.update", f.ID, what)
	s.hub.Publish(u.Name, Event{Op: "folders"})
	writeJSON(w, http.StatusOK, f)
}

// deleteFolder removes a folder with its subfolders and the files in them.
func (s *Server) deleteFolder(w http.ResponseWriter, r *http.Request) {
	if !s.foldersOK(w, r) {
		return
	}
	u := userOf(r)
	folders, files, err := s.store.DeleteFolder(r.Context(), u.Name, r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	for _, id := range files {
		s.blobs.Delete(id)
		s.hub.Publish(u.Name, Event{Op: "delete", ID: id, Kind: "file"})
	}
	s.audit(r, "folder.delete", r.PathValue("id"), fmt.Sprintf("%d folders, %d files", len(folders), len(files)))
	s.hub.Publish(u.Name, Event{Op: "folders"})
	writeJSON(w, http.StatusOK, map[string]int{"folders": len(folders), "files": len(files)})
}
