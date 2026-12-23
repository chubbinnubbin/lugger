package web

import (
	"os"
	"regexp"
	"testing"
)

// The release notes people see must cover exactly the versions in CHANGELOG.md, in
// the same order and with the same dates, so a release can't ship without them.
func TestReleaseNotesMatchChangelog(t *testing.T) {
	b, err := os.ReadFile("../../CHANGELOG.md")
	if err != nil {
		t.Fatal(err)
	}
	heads := regexp.MustCompile(`(?m)^## (\d+\.\d+\.\d+) - (\S+)`).FindAllStringSubmatch(string(b), -1)
	if len(heads) != len(Releases) {
		t.Fatalf("CHANGELOG.md has %d versions, Releases has %d", len(heads), len(Releases))
	}
	for i, h := range heads {
		r := Releases[i]
		if r.Version != h[1] || r.Date != h[2] {
			t.Errorf("entry %d: CHANGELOG %s %s, Releases %s %s", i, h[1], h[2], r.Version, r.Date)
		}
		if r.Summary == "" || len(r.Added)+len(r.Changed)+len(r.Fixed) == 0 {
			t.Errorf("%s: needs a summary and at least one note", r.Version)
		}
	}
	if regexp.MustCompile(`(?m)^## Unreleased`).Match(b) {
		t.Error("CHANGELOG.md: name the next version (## X.Y.Z - Unreleased) so its notes can be written")
	}
}
