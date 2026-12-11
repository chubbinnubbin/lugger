package client

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
)

// Folder is a decrypted folder in Files.
type Folder struct {
	ID         string `json:"id"`
	Parent     string `json:"parent,omitempty"` // "" = top level
	Name       string `json:"name"`
	Created    int64  `json:"created"`
	Updated    int64  `json:"updated"`
	Unreadable bool   `json:"unreadable,omitempty"`
}

type serverFolder struct {
	ID      string `json:"id"`
	Parent  string `json:"parent"`
	Meta    []byte `json:"meta"`
	Created int64  `json:"created"`
	Updated int64  `json:"updated"`
}

type folderMeta struct {
	Name string `json:"name"`
}

func (c *Client) decryptFolder(s serverFolder) Folder {
	f := Folder{ID: s.ID, Parent: s.Parent, Created: s.Created, Updated: s.Updated}
	var m folderMeta
	plain, err := c.open(s.Meta, metaAAD(s.ID, "folder"))
	if err != nil || json.Unmarshal(plain, &m) != nil {
		f.Unreadable, f.Name = true, "(cannot decrypt)"
	} else {
		f.Name = m.Name
	}
	return f
}

func (c *Client) sealFolderName(id, name string) ([]byte, error) {
	name = strings.TrimSpace(name)
	if name == "" || strings.Contains(name, "/") || len(name) > 255 {
		return nil, fmt.Errorf("folder name %q: must be 1-255 characters, no /", name)
	}
	b, _ := json.Marshal(folderMeta{Name: name})
	return c.seal(b, metaAAD(id, "folder")), nil
}

// Folders returns every folder (needs a token with the file kind).
func (c *Client) Folders(ctx context.Context) ([]Folder, error) {
	var res struct{ Folders []serverFolder }
	if err := c.getJSON(ctx, "/api/folders", &res); err != nil {
		return nil, err
	}
	out := make([]Folder, 0, len(res.Folders))
	for _, s := range res.Folders {
		out = append(out, c.decryptFolder(s))
	}
	return out, nil
}

// CreateFolder makes a folder inside parent ("" = top level).
func (c *Client) CreateFolder(ctx context.Context, name, parent string) (Folder, error) {
	id := NewID()
	meta, err := c.sealFolderName(id, name)
	if err != nil {
		return Folder{}, err
	}
	var s serverFolder
	if err := c.sendJSON(ctx, http.MethodPost, "/api/folders", map[string]any{"id": id, "parent": parent, "meta": meta}, &s); err != nil {
		return Folder{}, err
	}
	return c.decryptFolder(s), nil
}

// RenameFolder gives a folder a new name.
func (c *Client) RenameFolder(ctx context.Context, id, name string) (Folder, error) {
	meta, err := c.sealFolderName(id, name)
	if err != nil {
		return Folder{}, err
	}
	var s serverFolder
	if err := c.sendJSON(ctx, http.MethodPatch, "/api/folders/"+url.PathEscape(id), map[string]any{"meta": meta}, &s); err != nil {
		return Folder{}, err
	}
	return c.decryptFolder(s), nil
}

// MoveFolder puts a folder inside parent ("" = top level).
func (c *Client) MoveFolder(ctx context.Context, id, parent string) (Folder, error) {
	var s serverFolder
	if err := c.sendJSON(ctx, http.MethodPatch, "/api/folders/"+url.PathEscape(id), map[string]any{"parent": parent}, &s); err != nil {
		return Folder{}, err
	}
	return c.decryptFolder(s), nil
}

// DeleteFolder removes a folder, its subfolders and every file in them.
func (c *Client) DeleteFolder(ctx context.Context, id string) (folders, files int, err error) {
	var res struct{ Folders, Files int }
	err = c.sendJSON(ctx, http.MethodDelete, "/api/folders/"+url.PathEscape(id), nil, &res)
	return res.Folders, res.Files, err
}

// MoveItem puts a file in a folder ("" = top level).
func (c *Client) MoveItem(ctx context.Context, id, folder string) error {
	return c.sendJSON(ctx, http.MethodPatch, "/api/items/"+url.PathEscape(id), map[string]any{"folder": folder}, nil)
}

// Tree is a snapshot of the folders, for turning paths into ids and back.
type Tree struct {
	ByID map[string]Folder
}

// NewTree indexes folders.
func NewTree(fs []Folder) *Tree {
	t := &Tree{ByID: map[string]Folder{}}
	for _, f := range fs {
		t.ByID[f.ID] = f
	}
	return t
}

// Path is a folder's full path ("" for the top level), like "Projects/2026".
func (t *Tree) Path(id string) string {
	var parts []string
	for seen := 0; id != "" && seen < 64; seen++ {
		f, ok := t.ByID[id]
		if !ok {
			break
		}
		parts = append([]string{f.Name}, parts...)
		id = f.Parent
	}
	return strings.Join(parts, "/")
}

// Children lists a folder's subfolders by name ("" = top level).
func (t *Tree) Children(parent string) []Folder {
	var out []Folder
	for _, f := range t.ByID {
		if f.Parent == parent {
			out = append(out, f)
		}
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out
}

// ErrNoFolder means a path names no folder.
var ErrNoFolder = errors.New("no such folder")

func splitPath(path string) []string {
	var parts []string
	for _, p := range strings.Split(path, "/") {
		if p = strings.TrimSpace(p); p != "" {
			parts = append(parts, p)
		}
	}
	return parts
}

// Find turns a path ("a/b", "/" or "" for the top level) or a folder id into a folder id.
func (t *Tree) Find(path string) (string, error) {
	if _, ok := t.ByID[path]; ok {
		return path, nil
	}
	id := ""
	for _, name := range splitPath(path) {
		var hit []Folder
		for _, f := range t.Children(id) {
			if f.Name == name {
				hit = append(hit, f)
			}
		}
		switch len(hit) {
		case 0:
			return "", fmt.Errorf("%w: %s", ErrNoFolder, path)
		case 1:
			id = hit[0].ID
		default:
			return "", fmt.Errorf("%q has %d folders called %q; use the folder id", t.Path(id), len(hit), name)
		}
	}
	return id, nil
}

// MkdirAll returns the id of path, creating any folders that don't exist yet.
func (c *Client) MkdirAll(ctx context.Context, t *Tree, path string) (string, error) {
	id := ""
	for _, name := range splitPath(path) {
		next := ""
		for _, f := range t.Children(id) {
			if f.Name == name {
				next = f.ID
				break
			}
		}
		if next == "" {
			f, err := c.CreateFolder(ctx, name, id)
			if err != nil {
				return "", err
			}
			t.ByID[f.ID] = f
			next = f.ID
		}
		id = next
	}
	return id, nil
}
