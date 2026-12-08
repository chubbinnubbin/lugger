// Package config reads Lugger's settings from the environment.
package config

import (
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
)

// Config holds every setting. All come from LUGGER_* environment variables.
type Config struct {
	Listen  string // address to listen on, default :8080
	DataDir string // SQLite database and encrypted blobs, default /data

	// UserHeader names the header the proxy sets to the signed-in user
	// (Authentik forward-auth: X-authentik-username).
	UserHeader  string
	NameHeader  string // display name from the SSO (optional)
	EmailHeader string // email from the SSO (optional)
	// ProxySecret, when set, must arrive in X-Lugger-Proxy-Secret on every request.
	// Traefik adds it, so a container on the same Docker network cannot pose as the proxy.
	ProxySecret string
	// DevUser signs everyone in as this user when no user header is sent.
	// Only allowed when Listen is a loopback address.
	DevUser string
	// Admins may open Settings › About. Empty = everyone signed in.
	Admins []string

	MaxFileBytes   int64 // largest single file, default 10 GiB
	UserQuotaBytes int64 // per-person storage cap, 0 = none
	ClipRetainDays int   // unpinned clipboard items older than this are deleted, 0 = keep
	MinFreePercent float64
	LogLevel       string
}

func env(key, def string) string {
	if v, ok := os.LookupEnv(key); ok && strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return def
}

// secret reads KEY, or the file named by KEY_FILE (Docker secrets).
func secret(key string) (string, error) {
	if f := env(key+"_FILE", ""); f != "" {
		b, err := os.ReadFile(f)
		if err != nil {
			return "", fmt.Errorf("%s_FILE: %w", key, err)
		}
		return strings.TrimSpace(string(b)), nil
	}
	return env(key, ""), nil
}

func intEnv(key string, def int64) (int64, error) {
	v := env(key, "")
	if v == "" {
		return def, nil
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n < 0 {
		return 0, fmt.Errorf("%s: want a whole number of 0 or more, got %q", key, v)
	}
	return n, nil
}

// Load reads and checks the configuration.
func Load() (*Config, error) {
	c := &Config{
		Listen:      env("LUGGER_LISTEN", ":8080"),
		DataDir:     env("LUGGER_DATA_DIR", "/data"),
		UserHeader:  env("LUGGER_USER_HEADER", "X-authentik-username"),
		NameHeader:  env("LUGGER_NAME_HEADER", "X-authentik-name"),
		EmailHeader: env("LUGGER_EMAIL_HEADER", "X-authentik-email"),
		DevUser:     env("LUGGER_DEV_USER", ""),
		LogLevel:    env("LUGGER_LOG_LEVEL", "info"),
	}
	var err error
	if c.ProxySecret, err = secret("LUGGER_PROXY_SECRET"); err != nil {
		return nil, err
	}
	for _, a := range strings.Split(env("LUGGER_ADMINS", ""), ",") {
		if a = strings.TrimSpace(a); a != "" {
			c.Admins = append(c.Admins, strings.ToLower(a))
		}
	}
	mb, err := intEnv("LUGGER_MAX_FILE_MB", 10240)
	if err != nil {
		return nil, err
	}
	c.MaxFileBytes = mb << 20
	q, err := intEnv("LUGGER_USER_QUOTA_MB", 0)
	if err != nil {
		return nil, err
	}
	c.UserQuotaBytes = q << 20
	days, err := intEnv("LUGGER_CLIP_RETAIN_DAYS", 0)
	if err != nil {
		return nil, err
	}
	c.ClipRetainDays = int(days)
	pct, err := intEnv("LUGGER_MIN_FREE_PERCENT", 5)
	if err != nil {
		return nil, err
	}
	c.MinFreePercent = float64(pct)

	if c.DevUser != "" && !IsLoopback(c.Listen) {
		return nil, fmt.Errorf("LUGGER_DEV_USER is only allowed when LUGGER_LISTEN is a loopback address (got %q)", c.Listen)
	}
	if c.DevUser == "" && c.ProxySecret == "" {
		return nil, fmt.Errorf("LUGGER_PROXY_SECRET is required: set it here and in the Traefik middleware that adds X-Lugger-Proxy-Secret")
	}
	if c.ProxySecret != "" && len(c.ProxySecret) < 24 {
		return nil, fmt.Errorf("LUGGER_PROXY_SECRET must be at least 24 characters")
	}
	return c, nil
}

// IsLoopback reports whether a listen address binds only to loopback.
func IsLoopback(listen string) bool {
	host, _, err := net.SplitHostPort(listen)
	if err != nil {
		return false
	}
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// IsAdmin reports whether user may see Settings › About.
func (c *Config) IsAdmin(user string) bool {
	if len(c.Admins) == 0 {
		return true
	}
	user = strings.ToLower(user)
	for _, a := range c.Admins {
		if a == user {
			return true
		}
	}
	return false
}
