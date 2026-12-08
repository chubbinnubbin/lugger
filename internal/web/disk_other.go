//go:build !unix

package web

import "errors"

// diskSpace is only measured on Unix servers; elsewhere the disk checks are skipped.
func diskSpace(string) (free, total uint64, err error) {
	return 0, 0, errors.New("disk space not available on this platform")
}
