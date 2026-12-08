package store

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestMigrationsNumbered(t *testing.T) {
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range ms {
		if m.Version != i+1 {
			t.Errorf("migration %d has version %d: numbers must run 1, 2, 3…", i, m.Version)
		}
	}
}

func TestAuditLogAppendOnly(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err := s.Audit(ctx, "ada", "test", "", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.ExecContext(ctx, `UPDATE audit_log SET user = 'mallory'`); err == nil {
		t.Error("UPDATE on audit_log should fail")
	}
	if _, err := s.DB.ExecContext(ctx, `DELETE FROM audit_log`); err == nil {
		t.Error("DELETE on audit_log should fail")
	}
}

func TestReopenKeepsData(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.TouchUser(ctx, "ada"); err != nil {
		t.Fatal(err)
	}
	s.Close()
	s, err = Open(ctx, dir) // migrations must not run twice
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	_, users, err := s.Counts(ctx)
	if err != nil || users != 1 {
		t.Fatalf("users=%d err=%v", users, err)
	}
}

func TestRenameFromFerry(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	s.TouchUser(ctx, "ada")
	s.Close()
	// pretend it was made by the first release
	os.Rename(filepath.Join(dir, "lugger.db"), filepath.Join(dir, "ferry.db"))
	os.Remove(filepath.Join(dir, "lugger.db-wal"))
	os.Remove(filepath.Join(dir, "lugger.db-shm"))
	s, err = Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, users, _ := s.Counts(ctx); users != 1 {
		t.Errorf("data lost in the rename: users=%d", users)
	}
	if _, err := os.Stat(filepath.Join(dir, "ferry.db")); !os.IsNotExist(err) {
		t.Error("ferry.db still there")
	}
}
