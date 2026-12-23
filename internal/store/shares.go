package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// ErrGone means a share existed but can't be opened any more: expired or used up.
var (
	ErrExpired = errors.New("expired")
	ErrUsedUp  = errors.New("used_up")
)

// Share is a link to an encrypted copy of one item. Meta is ciphertext under the link key,
// OwnerMeta under the owner's key.
type Share struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"`
	Meta         []byte `json:"meta"`
	OwnerMeta    []byte `json:"ownerMeta,omitempty"`
	Size         int64  `json:"size"`
	Chunks       int    `json:"chunks"`
	Complete     bool   `json:"complete"`
	Password     bool   `json:"password"`
	MaxDownloads int    `json:"maxDownloads"`
	Downloads    int    `json:"downloads"`
	CreatedAt    int64  `json:"created"`
	ExpiresAt    int64  `json:"expires"`
	LastOpenAt   int64  `json:"lastOpen,omitempty"`
}

const shareCols = `id, kind, meta, owner_meta, size, chunks, complete, password, max_downloads, downloads, created_at, expires_at, coalesce(last_open_at, 0)`

func scanShare(sc interface{ Scan(...any) error }) (*Share, error) {
	var sh Share
	err := sc.Scan(&sh.ID, &sh.Kind, &sh.Meta, &sh.OwnerMeta, &sh.Size, &sh.Chunks, &sh.Complete, &sh.Password,
		&sh.MaxDownloads, &sh.Downloads, &sh.CreatedAt, &sh.ExpiresAt, &sh.LastOpenAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &sh, err
}

// CreateShare adds an incomplete share; its chunks follow.
func (s *Store) CreateShare(ctx context.Context, owner string, sh *Share) error {
	sh.CreatedAt = time.Now().UnixMilli()
	// Items and shares keep their chunks in one blob namespace: an id must be free in both.
	res, err := s.DB.ExecContext(ctx, `INSERT INTO shares (id, owner, kind, meta, owner_meta, size, chunks, password, max_downloads, created_at, expires_at)
		SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM items WHERE id = ?)`,
		sh.ID, owner, sh.Kind, sh.Meta, sh.OwnerMeta, sh.Size, sh.Chunks, sh.Password, sh.MaxDownloads, sh.CreatedAt, sh.ExpiresAt, sh.ID)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return ErrExists
		}
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrExists
	}
	return nil
}

// GetShare returns one of owner's shares.
func (s *Store) GetShare(ctx context.Context, owner, id string) (*Share, error) {
	return scanShare(s.DB.QueryRowContext(ctx, `SELECT `+shareCols+` FROM shares WHERE id = ? AND owner = ?`, id, owner))
}

// ListShares returns owner's shares, newest first.
func (s *Store) ListShares(ctx context.Context, owner string) ([]*Share, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT `+shareCols+` FROM shares WHERE owner = ? AND complete = 1 ORDER BY created_at DESC`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Share{}
	for rows.Next() {
		sh, err := scanShare(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sh)
	}
	return out, rows.Err()
}

// CompleteShare marks a share's chunks as all there.
func (s *Store) CompleteShare(ctx context.Context, owner, id string) error {
	res, err := s.DB.ExecContext(ctx, `UPDATE shares SET complete = 1 WHERE id = ? AND owner = ?`, id, owner)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteShare removes one of owner's shares (the caller deletes the chunks).
func (s *Store) DeleteShare(ctx context.Context, owner, id string) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM shares WHERE id = ? AND owner = ?`, id, owner)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// PublicShare returns a share for whoever holds its link: ErrNotFound when there is none (or it
// isn't finished uploading), ErrExpired or ErrUsedUp when it can't be opened any more.
func (s *Store) PublicShare(ctx context.Context, id string, now time.Time) (*Share, error) {
	sh, err := scanShare(s.DB.QueryRowContext(ctx, `SELECT `+shareCols+` FROM shares WHERE id = ? AND complete = 1`, id))
	if err != nil {
		return nil, err
	}
	sh.OwnerMeta = nil
	if sh.ExpiresAt <= now.UnixMilli() {
		return nil, ErrExpired
	}
	if sh.MaxDownloads > 0 && sh.Downloads >= sh.MaxDownloads {
		return nil, ErrUsedUp
	}
	return sh, nil
}

// OpenShare counts one download, atomically, unless the share has expired or is used up.
func (s *Store) OpenShare(ctx context.Context, id string, now time.Time) (*Share, error) {
	res, err := s.DB.ExecContext(ctx, `UPDATE shares SET downloads = downloads + 1, last_open_at = ?
		WHERE id = ? AND complete = 1 AND expires_at > ? AND (max_downloads = 0 OR downloads < max_downloads)`,
		now.UnixMilli(), id, now.UnixMilli())
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		_, err := s.PublicShare(ctx, id, now)
		if err == nil {
			err = ErrUsedUp // lost a race for the last download
		}
		return nil, err
	}
	return scanShare(s.DB.QueryRowContext(ctx, `SELECT `+shareCols+` FROM shares WHERE id = ?`, id))
}

// DeleteDeadShares removes shares that expired, were never finished (a day on), or were used up
// (once whoever opened them last has had grace to finish downloading). Returns their ids.
func (s *Store) DeleteDeadShares(ctx context.Context, now time.Time, grace time.Duration) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, `DELETE FROM shares WHERE expires_at <= ?
		OR (complete = 0 AND created_at < ?)
		OR (max_downloads > 0 AND downloads >= max_downloads AND coalesce(last_open_at, 0) < ?)
		RETURNING id`, now.UnixMilli(), now.Add(-24*time.Hour).UnixMilli(), now.Add(-grace).UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
