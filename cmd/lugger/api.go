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
  lugger api ls [clip|code|note|file]     list items (--json for machine output; --in dir for one folder)
  lugger api cat <id>                     print an item's contents
  lugger api get <id> [path]              save an item to a file (default: its own name)
  lugger api clip [text]                  send text to the clipboard (stdin if no text)
  lugger api clip --image <file>          send an image to the clipboard
  lugger api code <file|-> [--name n]     save a snippet (language from the name)
  lugger api note <file|->                save a note
  lugger api upload <file>... [--to dir]  add files to Files (--to creates the folder if needed)
  lugger api folders                      show the folder tree with ids
  lugger api mkdir <dir>                  make a folder (and any missing parents), e.g. Work/2026
  lugger api mv <id> <dir|/>              move a file into a folder (/ = top level)
  lugger api mvdir <dir> <dir|/>          move a folder inside another
  lugger api renamedir <dir> <new name>   rename a folder
  lugger api rmdir <dir> [--force]        delete a folder; --force if it holds files or folders
  lugger api edit <id> <file|->           replace a snippet, note or text clip
  lugger api rm <id>...                   delete
  lugger api pin|unpin <id>               pin or unpin
  lugger api watch                        print changes as they happen

Ids may be shortened to any unique prefix. Folders are paths like Work/2026, or folder ids.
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
		in, args := flag(args, "--in")
		kind := ""
		if len(args) > 0 {
			kind = args[0]
		}
		if in != "" {
			kind = "file"
		}
		items, err := c.List(ctx, kind)
		if err != nil {
			return err
		}
		// Folder paths only when the token can see files (folders belong to Files).
		var tree *client.Tree
		if kind == "" || kind == "file" {
			if fs, err := c.Folders(ctx); err == nil {
				tree = client.NewTree(fs)
			} else if in != "" {
				return err
			}
		}
		if in != "" {
			want, err := tree.Find(in)
			if err != nil {
				return err
			}
			kept := items[:0]
			for _, it := range items {
				if it.Folder == want {
					kept = append(kept, it)
				}
			}
			items = kept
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
			name := title(it)
			if tree != nil && it.Folder != "" {
				name = tree.Path(it.Folder) + "/" + name
			}
			fmt.Fprintf(tw, "%s\t%s\t%s%s\t%s\t%s\n", it.ID[:8], it.Kind, name, pin, client.FormatSize(it.Size),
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
		to, args := flag(args, "--to")
		if len(args) == 0 {
			return errors.New("usage: lugger api upload <file>... [--to dir]")
		}
		folder := ""
		if strings.Trim(to, "/ ") != "" {
			t, err := tree(ctx, c)
			if err != nil {
				return err
			}
			if folder, err = t.Find(to); err != nil {
				if !errors.Is(err, client.ErrNoFolder) {
					return err
				}
				if folder, err = c.MkdirAll(ctx, t, to); err != nil {
					return err
				}
			}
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
			it, err := c.CreateIn(ctx, "file", client.Meta{Name: filepath.Base(p), Type: ct}, f, st.Size(), false, folder)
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

	case "folders", "tree":
		t, err := tree(ctx, c)
		if err != nil {
			return err
		}
		if asJSON {
			fs := make([]client.Folder, 0, len(t.ByID))
			for _, f := range t.ByID {
				fs = append(fs, f)
			}
			return json.NewEncoder(os.Stdout).Encode(fs)
		}
		if len(t.ByID) == 0 {
			fmt.Println("no folders yet (make one with `lugger api mkdir <name>`)")
			return nil
		}
		var walk func(parent, indent string)
		walk = func(parent, indent string) {
			for _, f := range t.Children(parent) {
				fmt.Printf("%s  %s%s/\n", f.ID[:8], indent, f.Name)
				walk(f.ID, indent+"  ")
			}
		}
		walk("", "")
		return nil

	case "mkdir":
		if len(args) != 1 || strings.Trim(args[0], "/ ") == "" {
			return errors.New("usage: lugger api mkdir <dir>")
		}
		t, err := tree(ctx, c)
		if err != nil {
			return err
		}
		id, err := c.MkdirAll(ctx, t, args[0])
		if err != nil {
			return err
		}
		fmt.Printf("%s  %s/\n", id[:8], t.Path(id))
		return nil

	case "mv":
		if len(args) != 2 {
			return errors.New("usage: lugger api mv <file id> <dir|/>")
		}
		it, err := c.Get(ctx, args[0])
		if err != nil {
			return err
		}
		t, err := tree(ctx, c)
		if err != nil {
			return err
		}
		dest, err := findDir(t, args[1])
		if err != nil {
			return err
		}
		if err := c.MoveItem(ctx, it.ID, dest); err != nil {
			return err
		}
		fmt.Printf("moved %s  %s → /%s\n", it.ID[:8], title(it), t.Path(dest))
		return nil

	case "mvdir":
		if len(args) != 2 {
			return errors.New("usage: lugger api mvdir <dir> <dir|/>")
		}
		t, err := tree(ctx, c)
		if err != nil {
			return err
		}
		src, err := findDir(t, args[0])
		if err != nil || src == "" {
			return fmt.Errorf("no folder %q", args[0])
		}
		dest, err := findDir(t, args[1])
		if err != nil {
			return err
		}
		if _, err := c.MoveFolder(ctx, src, dest); err != nil {
			return err
		}
		fmt.Printf("moved %s/ → /%s\n", t.Path(src), t.Path(dest))
		return nil

	case "renamedir":
		if len(args) != 2 {
			return errors.New("usage: lugger api renamedir <dir> <new name>")
		}
		t, err := tree(ctx, c)
		if err != nil {
			return err
		}
		id, err := findDir(t, args[0])
		if err != nil || id == "" {
			return fmt.Errorf("no folder %q", args[0])
		}
		f, err := c.RenameFolder(ctx, id, args[1])
		if err != nil {
			return err
		}
		fmt.Printf("renamed %s/ → %s/\n", t.Path(id), f.Name)
		return nil

	case "rmdir":
		force, args := has(args, "--force")
		if len(args) != 1 {
			return errors.New("usage: lugger api rmdir <dir> [--force]")
		}
		t, err := tree(ctx, c)
		if err != nil {
			return err
		}
		id, err := findDir(t, args[0])
		if err != nil || id == "" {
			return fmt.Errorf("no folder %q", args[0])
		}
		if !force {
			if len(t.Children(id)) > 0 {
				return fmt.Errorf("%s/ has folders in it; add --force to delete it and everything inside", t.Path(id))
			}
			files, err := c.List(ctx, "file")
			if err != nil {
				return err
			}
			for _, it := range files {
				if it.Folder == id {
					return fmt.Errorf("%s/ has files in it; add --force to delete it and everything inside", t.Path(id))
				}
			}
		}
		nf, nfiles, err := c.DeleteFolder(ctx, id)
		if err != nil {
			return err
		}
		fmt.Printf("deleted %s/ (%d folders, %d files)\n", t.Path(id), nf, nfiles)
		return nil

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

func tree(ctx context.Context, c *client.Client) (*client.Tree, error) {
	fs, err := c.Folders(ctx)
	if err != nil {
		return nil, err
	}
	return client.NewTree(fs), nil
}

// findDir resolves a folder path or id; "/" and "" are the top level. A short id prefix works too.
func findDir(t *client.Tree, path string) (string, error) {
	if strings.Trim(path, "/ ") == "" {
		return "", nil
	}
	if id, err := t.Find(path); err == nil {
		return id, nil
	} else if len(path) >= 4 && !strings.Contains(path, "/") {
		var hit []string
		for id := range t.ByID {
			if strings.HasPrefix(id, strings.ToLower(path)) {
				hit = append(hit, id)
			}
		}
		if len(hit) == 1 {
			return hit[0], nil
		}
		return "", err
	} else {
		return "", err
	}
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
