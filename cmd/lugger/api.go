package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"

	"lugger/internal/client"
)

const apiUsage = `lugger api: use Lugger from scripts and the terminal, end-to-end encrypted.

Set LUGGER_URL (e.g. https://clip.example.com) and LUGGER_TOKEN (lgt_…), or put them in
~/.config/lugger/url and ~/.config/lugger/token. Make a token in Settings › API tokens.

  lugger api whoami                       who the token belongs to and what it may do
  lugger api ls [clip|code|note|file]     list items (--json for machine output)
  lugger api cat <id>                     print an item's contents
  lugger api get <id> [path]              save an item to a file (default: its own name)
  lugger api clip [text]                  send text to the clipboard (stdin if no text)
  lugger api clip --image <file>          send an image to the clipboard
  lugger api code <file|-> [--name n]     save a snippet (language from the name)
  lugger api note <file|->                save a note
  lugger api upload <file>...             add files to Files
  lugger api edit <id> <file|->           replace a snippet, note or text clip
  lugger api rm <id>...                   delete
  lugger api pin|unpin <id>               pin or unpin
  lugger api watch                        print changes as they happen

Ids may be shortened to any unique prefix.
`

func apiMain(args []string) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Print(apiUsage)
		return 0
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	c, err := connect(ctx)
	if err != nil {
		fmt.Fprintln(os.Stderr, "lugger:", err)
		return 1
	}
	if err := runAPI(ctx, c, args[0], args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "lugger:", err)
		return 1
	}
	return 0
}

func setting(env, file string) string {
	if v := strings.TrimSpace(os.Getenv(env)); v != "" {
		return v
	}
	if f := os.Getenv(env + "_FILE"); f != "" {
		b, _ := os.ReadFile(f)
		return strings.TrimSpace(string(b))
	}
	if dir, err := os.UserConfigDir(); err == nil {
		b, _ := os.ReadFile(filepath.Join(dir, "lugger", file))
		return strings.TrimSpace(string(b))
	}
	return ""
}

func connect(ctx context.Context) (*client.Client, error) {
	u, tok := setting("LUGGER_URL", "url"), setting("LUGGER_TOKEN", "token")
	if u == "" || tok == "" {
		return nil, errors.New("set LUGGER_URL and LUGGER_TOKEN (or ~/.config/lugger/url and token); see `lugger api help`")
	}
	c, err := client.Open(ctx, u, tok)
	if err != nil {
		return nil, err
	}
	if h, _ := os.Hostname(); h != "" {
		c.Device = h + " · CLI"
	}
	return c, nil
}

// flag pulls "--name value" out of args.
func flag(args []string, name string) (string, []string) {
	for i, a := range args {
		if a == name && i+1 < len(args) {
			return args[i+1], append(append([]string{}, args[:i]...), args[i+2:]...)
		}
		if v, ok := strings.CutPrefix(a, name+"="); ok {
			return v, append(append([]string{}, args[:i]...), args[i+1:]...)
		}
	}
	return "", args
}

func has(args []string, name string) (bool, []string) {
	for i, a := range args {
		if a == name {
			return true, append(append([]string{}, args[:i]...), args[i+1:]...)
		}
	}
	return false, args
}

func readInput(arg string) ([]byte, string, error) {
	if arg == "" || arg == "-" {
		b, err := io.ReadAll(os.Stdin)
		return b, "", err
	}
	b, err := os.ReadFile(arg)
	return b, filepath.Base(arg), err
}

func firstLine(b []byte) string {
	for _, l := range strings.Split(string(b), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			if len(l) > 120 {
				l = l[:120]
			}
			return l
		}
	}
	return ""
}

func title(it client.Item) string {
	for _, s := range []string{it.Meta.Title, it.Meta.Name, it.Meta.Preview} {
		if s = strings.TrimSpace(strings.ReplaceAll(s, "\n", " ")); s != "" {
			if len(s) > 60 {
				s = s[:57] + "…"
			}
			return s
		}
	}
	if it.Unreadable {
		return "(cannot decrypt)"
	}
	return "(untitled)"
}

func runAPI(ctx context.Context, c *client.Client, cmd string, args []string) error {
	asJSON, args := has(args, "--json")
	switch cmd {
	case "whoami":
		i := c.Info
		access := "read only"
		if i.CanWrite {
			access = "read and write"
		}
		exp := "never expires"
		if i.Expires > 0 {
			exp = "expires " + time.Unix(i.Expires, 0).Format(time.DateOnly)
		}
		quota := "no limit"
		if i.QuotaBytes > 0 {
			quota = client.FormatSize(i.QuotaBytes)
		}
		fmt.Printf("%s via token %q (lgt_%s)\n%s · %s · %s\nusing %s of %s · largest file %s · server %s\n",
			i.User, i.Name, i.ID, access, strings.Join(i.Kinds, ", "), exp,
			client.FormatSize(i.UsedBytes), quota, client.FormatSize(i.MaxFileBytes), i.Version)
		return nil

	case "ls", "list":
		kind := ""
		if len(args) > 0 {
			kind = args[0]
		}
		items, err := c.List(ctx, kind)
		if err != nil {
			return err
		}
		if asJSON {
			return json.NewEncoder(os.Stdout).Encode(items)
		}
		tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
		fmt.Fprintln(tw, "ID\tKIND\tNAME\tSIZE\tUPDATED")
		for _, it := range items {
			pin := ""
			if it.Pinned {
				pin = " 📌"
			}
			fmt.Fprintf(tw, "%s\t%s\t%s%s\t%s\t%s\n", it.ID[:8], it.Kind, title(it), pin, client.FormatSize(it.Size),
				time.UnixMilli(it.Updated).Format("2006-01-02 15:04"))
		}
		return tw.Flush()

	case "cat":
		if len(args) != 1 {
			return errors.New("usage: lugger api cat <id>")
		}
		it, err := c.Get(ctx, args[0])
		if err != nil {
			return err
		}
		return c.WriteBody(ctx, it, os.Stdout)

	case "get":
		if len(args) < 1 {
			return errors.New("usage: lugger api get <id> [path]")
		}
		it, err := c.Get(ctx, args[0])
		if err != nil {
			return err
		}
		path := ""
		if len(args) > 1 {
			path = args[1]
		} else {
			path = filepath.Base(firstNonEmpty(it.Meta.Name, it.Meta.Title, it.ID))
		}
		f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			return err
		}
		if err := c.WriteBody(ctx, it, f); err != nil {
			f.Close()
			os.Remove(path)
			return err
		}
		fmt.Fprintf(os.Stderr, "saved %s (%s)\n", path, client.FormatSize(it.Size))
		return f.Close()

	case "clip":
		if img, rest := flag(args, "--image"); img != "" {
			b, err := os.ReadFile(img)
			if err != nil {
				return err
			}
			if len(rest) > 0 {
				return errors.New("usage: lugger api clip --image <file>")
			}
			ct := mime.TypeByExtension(filepath.Ext(img))
			if !strings.HasPrefix(ct, "image/") {
				return fmt.Errorf("%s doesn't look like an image", img)
			}
			return printed(c.Create(ctx, "clip", client.Meta{Name: filepath.Base(img), Type: ct}, bytes.NewReader(b), int64(len(b)), false))
		}
		var b []byte
		if len(args) > 0 {
			b = []byte(strings.Join(args, " "))
		} else {
			var err error
			if b, err = io.ReadAll(os.Stdin); err != nil {
				return err
			}
		}
		if len(bytes.TrimSpace(b)) == 0 {
			return errors.New("nothing to send")
		}
		p := string(b)
		if len(p) > 200 {
			p = p[:200]
		}
		return printed(c.Create(ctx, "clip", client.Meta{Text: true, Type: "text/plain;charset=utf-8", Preview: p}, bytes.NewReader(b), int64(len(b)), false))

	case "code", "note":
		name, rest := flag(args, "--name")
		src := ""
		if len(rest) > 0 {
			src = rest[0]
		}
		b, base, err := readInput(src)
		if err != nil {
			return err
		}
		if name == "" {
			name = base
		}
		m := client.Meta{Preview: firstLine(b)}
		if cmd == "code" {
			m.Title = name
		} else {
			m.Title = strings.TrimLeft(firstLine(b), "# ")
		}
		return printed(c.Create(ctx, cmd, m, bytes.NewReader(b), int64(len(b)), false))

	case "upload":
		if len(args) == 0 {
			return errors.New("usage: lugger api upload <file>...")
		}
		for _, p := range args {
			f, err := os.Open(p)
			if err != nil {
				return err
			}
			st, err := f.Stat()
			if err != nil || st.IsDir() {
				f.Close()
				return fmt.Errorf("%s: not a file", p)
			}
			ct := mime.TypeByExtension(filepath.Ext(p))
			if ct == "" {
				ct = "application/octet-stream"
			}
			it, err := c.Create(ctx, "file", client.Meta{Name: filepath.Base(p), Type: ct}, f, st.Size(), false)
			f.Close()
			if err != nil {
				return fmt.Errorf("%s: %w", p, err)
			}
			fmt.Printf("%s  %s  %s\n", it.ID[:8], filepath.Base(p), client.FormatSize(it.Size))
		}
		return nil

	case "edit":
		if len(args) != 2 {
			return errors.New("usage: lugger api edit <id> <file|->")
		}
		it, err := c.Get(ctx, args[0])
		if err != nil {
			return err
		}
		b, _, err := readInput(args[1])
		if err != nil {
			return err
		}
		m := it.Meta
		m.Preview = firstLine(b)
		if it.Kind == "note" {
			m.Title = strings.TrimLeft(firstLine(b), "# ")
		}
		m.Device = c.Device
		return printed(c.Update(ctx, it, m, b))

	case "rm", "delete":
		if len(args) == 0 {
			return errors.New("usage: lugger api rm <id>...")
		}
		for _, id := range args {
			it, err := c.Get(ctx, id)
			if err != nil {
				return err
			}
			if err := c.Delete(ctx, it.ID); err != nil {
				return err
			}
			fmt.Printf("deleted %s  %s\n", it.ID[:8], title(it))
		}
		return nil

	case "pin", "unpin":
		if len(args) != 1 {
			return fmt.Errorf("usage: lugger api %s <id>", cmd)
		}
		it, err := c.Get(ctx, args[0])
		if err != nil {
			return err
		}
		return c.Pin(ctx, it.ID, cmd == "pin")

	case "watch":
		fmt.Fprintln(os.Stderr, "watching for changes (Ctrl+C to stop)")
		return c.Watch(ctx, func(e client.Event) {
			line := e.Op
			if e.ID != "" {
				line += " " + e.Kind + " " + e.ID[:8]
				if e.Op == "upsert" {
					if it, err := c.Get(ctx, e.ID); err == nil {
						line += "  " + title(it)
					}
				}
			}
			fmt.Println(time.Now().Format("15:04:05"), line)
		})
	}
	return fmt.Errorf("unknown command %q; see `lugger api help`", cmd)
}

func firstNonEmpty(ss ...string) string {
	for _, s := range ss {
		if s != "" {
			return s
		}
	}
	return ""
}

func printed(it client.Item, err error) error {
	if err != nil {
		return err
	}
	fmt.Printf("%s  %s  %s\n", it.ID[:8], it.Kind, title(it))
	return nil
}
