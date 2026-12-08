package store

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// Token is an API token's record. The secret itself is never stored.
type Token struct {
	ID         string   `json:"id"`
	Owner      string   `json:"owner"`
	Name       string   `json:"name"`
	AuthHash   []byte   `json:"-"`
	Wrapped    string   `json:"-"`
	CanWrite   bool     `json:"canWrite"`
	Kinds      []string `json:"kinds"`
	CreatedAt  int64    `json:"created"`
	UpdatedAt  int64    `json:"updated"`
	RotatedAt  int64    `json:"rotated"`
	LastUsedAt int64    `json:"lastUsed"`
	LastUsedIP string   `json:"lastUsedIp"`
	ExpiresAt  int64    `json:"expires"`
	RevokedAt  int64    `json:"revoked"`
}

// Active reports whether the token can be used now.
func (t *Token) Active(now time.Time) bool {
	return t.RevokedAt == 0 && (t.ExpiresAt == 0 || now.Unix() < t.ExpiresAt)
}

// AllowsKind reports whether the token covers items of kind.
func (t *Token) AllowsKind(kind string) bool {
	for _, k := range t.Kinds {
		if k == kind {
			return true
		}
	}
	return false
}

// AuthOK compares a presented auth value with the stored hash.
func (t *Token) AuthOK(auth []byte) bool {
	return subtle.ConstantTimeCompare(HashToken(auth), t.AuthHash) == 1
}

const tokenCols = `id, owner, name, auth_hash, wrapped, can_write, kinds, created_at, updated_at,
	coalesce(rotated_at, 0), coalesce(last_used_at, 0), coalesce(last_used_ip, ''), expires_at, coalesce(revoked_at, 0)`

func scanToken(sc interface{ Scan(...any) error }) (*Token, error) {
	t := &Token{}
	var kinds string
	err := sc.Scan(&t.ID, &t.Owner, &t.Name, &t.AuthHash, &t.Wrapped, &t.CanWrite, &kinds, &t.CreatedAt, &t.UpdatedAt,
		&t.RotatedAt, &t.LastUsedAt, &t.LastUsedIP, &t.ExpiresAt, &t.RevokedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	t.Kinds = strings.Split(kinds, ",")
	return t, err
}

// GetToken finds a token by id (any owner): used to authenticate a request.
func (s *Store) GetToken(ctx context.Context, id string) (*Token, error) {
	return scanToken(s.DB.QueryRowContext(ctx, `SELECT `+tokenCols+` FROM api_tokens WHERE id = ?`, id))
}

// ListTokens returns a person's tokens, newest first, revoked ones included.
func (s *Store) ListTokens(ctx context.Context, owner string) ([]*Token, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT `+tokenCols+` FROM api_tokens WHERE owner = ? ORDER BY revoked_at IS NOT NULL, created_at DESC`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Token{}
	for rows.Next() {
		t, err := scanToken(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// ActiveTokens counts a person's usable tokens.
func (s *Store) ActiveTokens(ctx context.Context, owner string) (int, error) {
	var n int
	err := s.DB.QueryRowContext(ctx, `SELECT count(*) FROM api_tokens WHERE owner = ? AND revoked_at IS NULL AND (expires_at = 0 OR expires_at > ?)`,
		owner, time.Now().Unix()).Scan(&n)
	return n, err
}

// CreateToken stores a new token. ErrExists if the id is taken.
func (s *Store) CreateToken(ctx context.Context, t *Token) error {
	now := time.Now().Unix()
	t.CreatedAt, t.UpdatedAt = now, now
	_, err := s.DB.ExecContext(ctx, `INSERT INTO api_tokens (id, owner, name, auth_hash, wrapped, can_write, kinds, created_at, updated_at, expires_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, t.ID, t.Owner, t.Name, t.AuthHash, t.Wrapped, t.CanWrite, strings.Join(t.Kinds, ","), now, now, t.ExpiresAt)
	if err != nil && strings.Contains(err.Error(), "UNIQUE") {
		return ErrExists
	}
	return err
}

// UpdateToken changes a live token's name, access and expiry.
func (s *Store) UpdateToken(ctx context.Context, owner, id, name string, canWrite bool, kinds []string, expires int64) (*Token, error) {
	res, err := s.DB.ExecContext(ctx, `UPDATE api_tokens SET name = ?, can_write = ?, kinds = ?, expires_at = ?, updated_at = ?
		WHERE owner = ? AND id = ? AND revoked_at IS NULL`, name, canWrite, strings.Join(kinds, ","), expires, time.Now().Unix(), owner, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return s.GetToken(ctx, id)
}

// RotateToken gives a live token a new secret (new auth hash and wrapped key); the old one stops working.
func (s *Store) RotateToken(ctx context.Context, owner, id string, authHash []byte, wrapped string) (*Token, error) {
	now := time.Now().Unix()
	res, err := s.DB.ExecContext(ctx, `UPDATE api_tokens SET auth_hash = ?, wrapped = ?, rotated_at = ?, updated_at = ?
		WHERE owner = ? AND id = ? AND revoked_at IS NULL`, authHash, wrapped, now, now, owner, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return s.GetToken(ctx, id)
}

// RevokeToken stops a token for good. Its record stays for the audit trail.
func (s *Store) RevokeToken(ctx context.Context, owner, id string) error {
	now := time.Now().Unix()
	res, err := s.DB.ExecContext(ctx, `UPDATE api_tokens SET revoked_at = ?, updated_at = ?, wrapped = '' WHERE owner = ? AND id = ? AND revoked_at IS NULL`,
		now, now, owner, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// RevokeAllTokens stops every token a person has (their vault was reset).
func (s *Store) RevokeAllTokens(ctx context.Context, owner string) error {
	now := time.Now().Unix()
	_, err := s.DB.ExecContext(ctx, `UPDATE api_tokens SET revoked_at = ?, updated_at = ?, wrapped = '' WHERE owner = ? AND revoked_at IS NULL`, now, now, owner)
	return err
}

// TouchToken records use, at most once a minute per token.
func (s *Store) TouchToken(ctx context.Context, id, ip string) error {
	now := time.Now().Unix()
	_, err := s.DB.ExecContext(ctx, `UPDATE api_tokens SET last_used_at = ?, last_used_ip = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)`,
		now, ip, id, now-60)
	return err
}

// ---- profiles ----

// Profile is what a person sees about themselves.
type Profile struct {
	DisplayName string `json:"displayName"`
	Email       string `json:"email"`
	Prefs       string `json:"-"`
}

// UpdateProfile records the name and email the SSO sent, when they changed.
func (s *Store) UpdateProfile(ctx context.Context, user, name, email string) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE users SET display_name = ?, email = ?
		WHERE name = ? AND (coalesce(display_name, '') <> ? OR coalesce(email, '') <> ?)`, name, email, user, name, email)
	return err
}

// GetProfile returns a person's profile.
func (s *Store) GetProfile(ctx context.Context, user string) (*Profile, error) {
	p := &Profile{}
	err := s.DB.QueryRowContext(ctx, `SELECT coalesce(display_name, ''), coalesce(email, ''), coalesce(prefs, '') FROM users WHERE name = ?`, user).
		Scan(&p.DisplayName, &p.Email, &p.Prefs)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return p, err
}

// SetPrefs saves a person's look preferences (JSON).
func (s *Store) SetPrefs(ctx context.Context, user, prefs string) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE users SET prefs = ? WHERE name = ?`, prefs, user)
	return err
}

// DeleteUser removes a person, their tokens and every item; returns item ids so blobs can go too.
func (s *Store) DeleteUser(ctx context.Context, user string) ([]string, error) {
	ids, err := s.ResetUser(ctx, user)
	if err != nil {
		return nil, err
	}
	res, err := s.DB.ExecContext(ctx, `DELETE FROM users WHERE name = ?`, user)
	if err != nil {
		return ids, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ids, ErrNotFound
	}
	return ids, nil
}
