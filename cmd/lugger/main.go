// Lugger: move text, code, screenshots, notes and files between your computers,
// encrypted in the browser so the server only ever holds ciphertext.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"lugger/internal/blobs"
	"lugger/internal/config"
	"lugger/internal/store"
	"lugger/internal/web"
)

// Set at build time with -ldflags "-X main.version=… -X main.commit=… -X main.built=…".
var (
	version = "dev"
	commit  = ""
	built   = ""
)

func main() {
	cmd := "serve"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	switch cmd {
	case "serve":
		if err := serve(); err != nil {
			fmt.Fprintln(os.Stderr, "lugger:", err)
			os.Exit(1)
		}
	case "healthcheck":
		os.Exit(healthcheck())
	case "version":
		fmt.Println(version, commit, built)
	case "api":
		os.Exit(apiMain(os.Args[2:]))
	default:
		fmt.Fprintln(os.Stderr, "usage: lugger [serve|healthcheck|version|api]")
		os.Exit(2)
	}
}

// healthcheck is the container HEALTHCHECK: GET /healthz on the local listener.
func healthcheck() int {
	addr := os.Getenv("LUGGER_LISTEN")
	if addr == "" {
		addr = ":8080"
	}
	if addr[0] == ':' {
		addr = "127.0.0.1" + addr
	}
	c := http.Client{Timeout: 3 * time.Second}
	res, err := c.Get("http://" + addr + "/healthz")
	if err != nil {
		return 1
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func serve() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	level := new(slog.LevelVar)
	if err := level.UnmarshalText([]byte(cfg.LogLevel)); err != nil {
		return fmt.Errorf("LUGGER_LOG_LEVEL: %w", err)
	}
	log := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: level}))

	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	st, err := store.Open(ctx, cfg.DataDir)
	if err != nil {
		return fmt.Errorf("database: %w", err)
	}
	defer st.Close()
	bl, err := blobs.New(filepath.Join(cfg.DataDir, "blobs"))
	if err != nil {
		return err
	}
	srv, err := web.New(cfg, st, bl, log, level, version, commit, built)
	if err != nil {
		return err
	}
	if err := srv.LoadLimits(ctx); err != nil {
		return fmt.Errorf("storage settings: %w", err)
	}
	go srv.RunJobs(ctx)

	hs := &http.Server{
		Addr:              cfg.Listen,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       5 * time.Minute, // one 4 MiB chunk on a slow link
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    64 << 10,
		// Requests see the shutdown signal, so open event streams end promptly.
		BaseContext: func(net.Listener) context.Context { return ctx },
		// No WriteTimeout: the event stream and large downloads stay open.
	}
	log.Info("lugger starting", "version", version, "commit", commit, "listen", cfg.Listen, "data", cfg.DataDir,
		"dev_user", cfg.DevUser != "", "admins", len(cfg.Admins))
	errc := make(chan error, 1)
	go func() { errc <- hs.ListenAndServe() }()
	select {
	case err := <-errc:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
	}
	log.Info("lugger stopping")
	shut, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return hs.Shutdown(shut)
}
