// Package client talks to a Lugger server with an API token, encrypting and decrypting
// exactly like the browser does (web/src/crypto.ts), so either side can read what the other wrote.
package client

import (
	"bufio"
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Meta mirrors the encrypted item metadata the page writes.
type Meta struct {
	Title   string `json:"title,omitempty"`
	Name    string `json:"name,omitempty"`
	Type    string `json:"type,omitempty"`
	Lang    string `json:"lang,omitempty"`
	Auto    string `json:"auto,omitempty"`
	Text    bool   `json:"text,omitempty"`
	Device  string `json:"device,omitempty"`
	Preview string `json:"preview,omitempty"`
}

// Item is a decrypted item record (the body is fetched separately).
type Item struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Meta       Meta   `json:"meta"`
	Size       int64  `json:"size"`
	Chunks     int    `json:"chunks"`
	Pinned     bool   `json:"pinned"`
	Rev        int    `json:"rev"`
	Created    int64  `json:"created"`
	Updated    int64  `json:"updated"`
	Folder     string `json:"folder,omitempty"` // files: the folder id, "" = top level
	Unreadable bool   `json:"unreadable,omitempty"`
}

type serverItem struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Meta     []byte `json:"meta"`
	Size     int64  `json:"size"`
	Chunks   int    `json:"chunks"`
	Complete bool   `json:"complete"`
	Pinned   bool   `json:"pinned"`
	Rev      int    `json:"rev"`
	Created  int64  `json:"created"`
	Updated  int64  `json:"updated"`
	Folder   string `json:"folder"`
}

// Info is what the server says about the token.
type Info struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	User         string   `json:"user"`
	CanWrite     bool     `json:"canWrite"`
	Kinds        []string `json:"kinds"`
	Expires      int64    `json:"expires"`
	Wrapped      string   `json:"wrapped"`
	ChunkPlain   int64    `json:"chunkPlain"`
	MaxFileBytes int64    `json:"maxFileBytes"`
	QuotaBytes   int64    `json:"quotaBytes"`
	UsedBytes    int64    `json:"usedBytes"`
	Version      string   `json:"version"`
}

// Client is a signed-in, unlocked connection.
type Client struct {
	base   *url.URL
	bearer string
	enc    cipher.AEAD
	Info   Info
	HTTP   *http.Client
	Device string
}

// Error is an error answer from the server.
type Error struct {
	Status int
	Code   string
}

func (e *Error) Error() string { return fmt.Sprintf("lugger: %s (HTTP %d)", e.Code, e.Status) }

var zeroSalt = make([]byte, 32)

func derive(secret []byte, info string) ([]byte, error) {
	return hkdf.Key(sha256.New, secret, zeroSalt, info, 32)
}

func gcm(key []byte) (cipher.AEAD, error) {
	b, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(b)
}

// ParseToken splits lgt_<id>_<secret>.
func ParseToken(tok string) (id string, secret []byte, err error) {
	parts := strings.SplitN(strings.TrimSpace(tok), "_", 3)
	if len(parts) != 3 || parts[0] != "lgt" || len(parts[1]) != 12 {
		return "", nil, errors.New("not a Lugger API token (want lgt_<id>_<secret>)")
	}
	secret, err = base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(secret) != 32 {
		return "", nil, errors.New("Lugger API token secret is malformed")
	}
	return parts[1], secret, nil
}

// Open signs in with the token and unwraps the vault key. The secret never leaves this process.
func Open(ctx context.Context, baseURL, token string) (*Client, error) {
	u, err := url.Parse(strings.TrimRight(baseURL, "/"))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return nil, fmt.Errorf("bad Lugger URL %q", baseURL)
	}
	id, secret, err := ParseToken(token)
	if err != nil {
		return nil, err
	}
	auth, err := derive(secret, "ferry/token-auth/v1")
	if err != nil {
		return nil, err
	}
	wrapKey, err := derive(secret, "ferry/token-wrap/v1")
	if err != nil {
		return nil, err
	}
	c := &Client{base: u, bearer: "Bearer lgt_" + id + "_" + base64.RawURLEncoding.EncodeToString(auth),
		HTTP: &http.Client{Timeout: 5 * time.Minute}, Device: "Lugger CLI"}
	if err := c.getJSON(ctx, "/api/token", &c.Info); err != nil {
		return nil, err
	}
	wrapped, err := base64.StdEncoding.DecodeString(c.Info.Wrapped)
	if err != nil || len(wrapped) < 28 {
		return nil, errors.New("server sent no usable key for this token")
	}
	wg, err := gcm(wrapKey)
	if err != nil {
		return nil, err
	}
	master, err := wg.Open(nil, wrapped[:12], wrapped[12:], []byte("ferry/token/v1/"+c.Info.User+"/"+id))
	if err != nil {
		return nil, errors.New("this token's key doesn't open the vault (was it rotated?)")
	}
	encKey, err := derive(master, "ferry/enc/v1")
	if err != nil {
		return nil, err
	}
	if c.enc, err = gcm(encKey); err != nil {
		return nil, err
	}
	return c, nil
}

// ---- crypto, matching web/src/crypto.ts ----

func metaAAD(id, kind string) []byte { return []byte("ferry/meta/v1/" + id + "/" + kind) }
func chunkAAD(id string, n, total int) []byte {
	return []byte(fmt.Sprintf("ferry/chunk/v1/%s/%d/%d", id, n, total))
}

func (c *Client) seal(plain, aad []byte) []byte {
	iv := make([]byte, 12)
	rand.Read(iv)
	return append(iv, c.enc.Seal(nil, iv, plain, aad)...)
}

func (c *Client) open(ct, aad []byte) ([]byte, error) {
	if len(ct) < 28 {
		return nil, errors.New("ciphertext too short")
	}
	return c.enc.Open(nil, ct[:12], ct[12:], aad)
}

// NewID is a new item id: 26 base32 characters.
func NewID() string {
	b := make([]byte, 17)
	rand.Read(b)
	return strings.ToLower(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(b))[:26]
}

func (c *Client) decryptItem(s serverItem) Item {
	it := Item{ID: s.ID, Kind: s.Kind, Size: s.Size, Chunks: s.Chunks, Pinned: s.Pinned, Rev: s.Rev, Created: s.Created, Updated: s.Updated, Folder: s.Folder}
	plain, err := c.open(s.Meta, metaAAD(s.ID, s.Kind))
	if err != nil || json.Unmarshal(plain, &it.Meta) != nil {
		it.Unreadable = true
	}
	return it
}

// ---- HTTP ----

func (c *Client) do(ctx context.Context, method, path string, body io.Reader, ctype string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.base.String()+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", c.bearer)
	req.Header.Set("User-Agent", "lugger-cli")
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode >= 300 {
		defer res.Body.Close()
		var e struct{ Error string }
		json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&e)
		if e.Error == "" {
			e.Error = http.StatusText(res.StatusCode)
			if res.StatusCode == http.StatusFound || res.StatusCode == http.StatusUnauthorized {
				e.Error = "not signed in (is the proxy routing Bearer requests to Lugger?)"
			}
		}
		return nil, &Error{Status: res.StatusCode, Code: e.Error}
	}
	return res, nil
}

func (c *Client) getJSON(ctx context.Context, path string, out any) error {
	res, err := c.do(ctx, http.MethodGet, path, nil, "")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	return json.NewDecoder(res.Body).Decode(out)
}

func (c *Client) sendJSON(ctx context.Context, method, path string, in, out any) error {
	b, err := json.Marshal(in)
	if err != nil {
		return err
	}
	res, err := c.do(ctx, method, path, bytes.NewReader(b), "application/json")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if out != nil {
		return json.NewDecoder(res.Body).Decode(out)
	}
	return nil
}

// ---- items ----

// List returns items of one kind ("" = every kind the token covers), newest first.
func (c *Client) List(ctx context.Context, kind string) ([]Item, error) {
	path := "/api/items"
	if kind != "" {
		path += "?kind=" + url.QueryEscape(kind)
	}
	var res struct{ Items []serverItem }
	if err := c.getJSON(ctx, path, &res); err != nil {
		return nil, err
	}
	out := make([]Item, 0, len(res.Items))
	for _, s := range res.Items {
		out = append(out, c.decryptItem(s))
	}
	return out, nil
}

// Get returns one item. id may be a unique prefix.
func (c *Client) Get(ctx context.Context, id string) (Item, error) {
	if len(id) < 26 {
		items, err := c.List(ctx, "")
		if err != nil {
			return Item{}, err
		}
		var hit []Item
		for _, it := range items {
			if strings.HasPrefix(it.ID, strings.ToLower(id)) {
				hit = append(hit, it)
			}
		}
		switch len(hit) {
		case 0:
			return Item{}, &Error{Status: 404, Code: "not_found"}
		case 1:
			return hit[0], nil
		default:
			return Item{}, fmt.Errorf("%q matches %d items; use more of the id", id, len(hit))
		}
	}
	var s serverItem
	if err := c.getJSON(ctx, "/api/items/"+url.PathEscape(id), &s); err != nil {
		return Item{}, err
	}
	return c.decryptItem(s), nil
}

// WriteBody decrypts an item's body into w, chunk by chunk.
func (c *Client) WriteBody(ctx context.Context, it Item, w io.Writer) error {
	for n := 0; n < it.Chunks; n++ {
		res, err := c.do(ctx, http.MethodGet, fmt.Sprintf("/api/items/%s/chunks/%d", it.ID, n), nil, "")
		if err != nil {
			return err
		}
		ct, err := io.ReadAll(io.LimitReader(res.Body, c.Info.ChunkPlain+4096))
		res.Body.Close()
		if err != nil {
			return err
		}
		plain, err := c.open(ct, chunkAAD(it.ID, n, it.Chunks))
		if err != nil {
			return fmt.Errorf("chunk %d failed to decrypt: %w", n, err)
		}
		if _, err := w.Write(plain); err != nil {
			return err
		}
	}
	return nil
}

// Create encrypts and uploads r (size bytes) as a new item.
func (c *Client) Create(ctx context.Context, kind string, meta Meta, r io.Reader, size int64, pinned bool) (Item, error) {
	return c.CreateIn(ctx, kind, meta, r, size, pinned, "")
}

// CreateIn is Create into a folder (files only; "" = top level).
func (c *Client) CreateIn(ctx context.Context, kind string, meta Meta, r io.Reader, size int64, pinned bool, folder string) (Item, error) {
	if meta.Device == "" {
		meta.Device = c.Device
	}
	id := NewID()
	plainChunk := c.Info.ChunkPlain
	chunks := int((size + plainChunk - 1) / plainChunk)
	if chunks < 1 {
		chunks = 1
	}
	metaJSON, _ := json.Marshal(meta)
	base := map[string]any{"id": id, "kind": kind, "meta": c.seal(metaJSON, metaAAD(id, kind)), "size": size, "chunks": chunks, "pinned": pinned}
	if folder != "" {
		base["folder"] = folder
	}
	var s serverItem
	if chunks == 1 {
		buf, err := io.ReadAll(io.LimitReader(r, plainChunk+1))
		if err != nil {
			return Item{}, err
		}
		base["body"] = c.seal(buf, chunkAAD(id, 0, 1))
		if err := c.sendJSON(ctx, http.MethodPost, "/api/items", base, &s); err != nil {
			return Item{}, err
		}
	} else {
		if err := c.sendJSON(ctx, http.MethodPost, "/api/items", base, nil); err != nil {
			return Item{}, err
		}
		buf := make([]byte, plainChunk)
		br := bufio.NewReaderSize(r, 1<<20)
		for n := 0; n < chunks; n++ {
			k, err := io.ReadFull(br, buf)
			if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !(errors.Is(err, io.EOF) && n == chunks-1) {
				c.Delete(ctx, id)
				return Item{}, err
			}
			ct := c.seal(buf[:k], chunkAAD(id, n, chunks))
			res, err := c.do(ctx, http.MethodPut, fmt.Sprintf("/api/items/%s/chunks/%d", id, n), bytes.NewReader(ct), "application/octet-stream")
			if err != nil {
				c.Delete(ctx, id)
				return Item{}, err
			}
			res.Body.Close()
		}
		if err := c.sendJSON(ctx, http.MethodPost, "/api/items/"+id+"/complete", nil, &s); err != nil {
			return Item{}, err
		}
	}
	return c.decryptItem(s), nil
}

// Update replaces a single-chunk item's body (snippets, notes, text clips) and meta.
func (c *Client) Update(ctx context.Context, it Item, meta Meta, body []byte) (Item, error) {
	if it.Chunks != 1 {
		return Item{}, errors.New("only snippets, notes and text clips can be edited in place")
	}
	metaJSON, _ := json.Marshal(meta)
	req := map[string]any{"rev": it.Rev, "meta": c.seal(metaJSON, metaAAD(it.ID, it.Kind))}
	if body != nil {
		req["size"] = len(body)
		req["body"] = c.seal(body, chunkAAD(it.ID, 0, 1))
	}
	var s serverItem
	if err := c.sendJSON(ctx, http.MethodPut, "/api/items/"+it.ID, req, &s); err != nil {
		return Item{}, err
	}
	return c.decryptItem(s), nil
}

// Delete removes an item.
func (c *Client) Delete(ctx context.Context, id string) error {
	res, err := c.do(ctx, http.MethodDelete, "/api/items/"+url.PathEscape(id), nil, "")
	if err != nil {
		return err
	}
	return res.Body.Close()
}

// Pin pins or unpins an item.
func (c *Client) Pin(ctx context.Context, id string, pinned bool) error {
	return c.sendJSON(ctx, http.MethodPatch, "/api/items/"+url.PathEscape(id), map[string]bool{"pinned": pinned}, nil)
}

// Event is a live change notice.
type Event struct {
	Op   string `json:"op"`
	ID   string `json:"id"`
	Kind string `json:"kind"`
}

// Watch calls fn for each live event until ctx ends or the stream drops.
func (c *Client) Watch(ctx context.Context, fn func(Event)) error {
	res, err := c.do(ctx, http.MethodGet, "/api/events", nil, "")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	sc := bufio.NewScanner(res.Body)
	for sc.Scan() {
		line := sc.Text()
		if data, ok := strings.CutPrefix(line, "data: "); ok {
			var e Event
			if json.Unmarshal([]byte(data), &e) == nil {
				fn(e)
			}
		}
	}
	return sc.Err()
}

// FormatSize is a short human size.
func FormatSize(n int64) string {
	if n < 1024 {
		return strconv.FormatInt(n, 10) + " B"
	}
	f, units := float64(n)/1024, []string{"KB", "MB", "GB", "TB"}
	i := 0
	for f >= 1024 && i < len(units)-1 {
		f /= 1024
		i++
	}
	if f >= 100 {
		return fmt.Sprintf("%.0f %s", f, units[i])
	}
	return fmt.Sprintf("%.1f %s", f, units[i])
}
