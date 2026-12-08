// Package blobs stores encrypted item chunks on disk. The server never sees plaintext:
// each chunk is AES-GCM ciphertext made in the browser.
package blobs

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"time"
)

var idRE = regexp.MustCompile(`^[a-z2-7]{26}$`)

// ValidID reports whether id is a Lugger item id (26 base32 characters, 130 random bits).
func ValidID(id string) bool { return idRE.MatchString(id) }

// Store is a directory of chunk files: <root>/<id[:2]>/<id>/<n>.
type Store struct{ Root string }

// New creates the blob directory if needed.
func New(root string) (*Store, error) {
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, err
	}
	return &Store{Root: root}, nil
}

func (s *Store) dir(id string) string { return filepath.Join(s.Root, id[:2], id) }

func (s *Store) path(id string, n int) string { return filepath.Join(s.dir(id), strconv.Itoa(n)) }

// Write stores chunk n of an item from r, at most max bytes. The write is atomic.
func (s *Store) Write(id string, n int, r io.Reader, max int64) (int64, error) {
	if !ValidID(id) || n < 0 {
		return 0, errors.New("bad chunk address")
	}
	if err := os.MkdirAll(s.dir(id), 0o700); err != nil {
		return 0, err
	}
	tmp, err := os.CreateTemp(s.dir(id), ".up-*")
	if err != nil {
		return 0, err
	}
	defer os.Remove(tmp.Name())
	written, err := io.Copy(tmp, io.LimitReader(r, max+1))
	if err != nil {
		tmp.Close()
		return 0, err
	}
	if written > max {
		tmp.Close()
		return 0, fmt.Errorf("chunk larger than %d bytes", max)
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return 0, err
	}
	if err := tmp.Close(); err != nil {
		return 0, err
	}
	return written, os.Rename(tmp.Name(), s.path(id, n))
}

// Stage writes a replacement chunk 0 next to the current one; Commit or Discard it afterwards.
func (s *Store) Stage(id string, data []byte) (string, error) {
	if !ValidID(id) {
		return "", errors.New("bad id")
	}
	if err := os.MkdirAll(s.dir(id), 0o700); err != nil {
		return "", err
	}
	f, err := os.CreateTemp(s.dir(id), ".stage-*")
	if err != nil {
		return "", err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(f.Name())
		return "", err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(f.Name())
		return "", err
	}
	return f.Name(), f.Close()
}

// Commit makes a staged file chunk 0.
func (s *Store) Commit(id, staged string) error { return os.Rename(staged, s.path(id, 0)) }

// Discard drops a staged file.
func (s *Store) Discard(staged string) { os.Remove(staged) }

// Open opens chunk n for reading.
func (s *Store) Open(id string, n int) (*os.File, error) {
	if !ValidID(id) || n < 0 {
		return nil, os.ErrNotExist
	}
	return os.Open(s.path(id, n))
}

// Has reports whether chunks 0..count-1 all exist.
func (s *Store) Has(id string, count int) bool {
	for n := 0; n < count; n++ {
		if _, err := os.Stat(s.path(id, n)); err != nil {
			return false
		}
	}
	return true
}

// Delete removes an item's chunks.
func (s *Store) Delete(id string) error {
	if !ValidID(id) {
		return nil
	}
	return os.RemoveAll(s.dir(id))
}

// Sweep removes blob directories whose ids are not in keep and that have not changed
// since before olderThan (so an upload that starts during the sweep is left alone).
func (s *Store) Sweep(keep map[string]bool, olderThan time.Time) (int, error) {
	prefixes, err := os.ReadDir(s.Root)
	if err != nil {
		return 0, err
	}
	removed := 0
	for _, p := range prefixes {
		if !p.IsDir() {
			continue
		}
		items, err := os.ReadDir(filepath.Join(s.Root, p.Name()))
		if err != nil {
			continue
		}
		for _, it := range items {
			if ValidID(it.Name()) && !keep[it.Name()] {
				if info, err := it.Info(); err != nil || info.ModTime().After(olderThan) {
					continue
				}
				if os.RemoveAll(filepath.Join(s.Root, p.Name(), it.Name())) == nil {
					removed++
				}
			}
		}
	}
	return removed, nil
}
