package web

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"
)

// Event tells a user's other browsers that something changed.
type Event struct {
	Op   string `json:"op"` // upsert, delete, reset, vault
	ID   string `json:"id,omitempty"`
	Kind string `json:"kind,omitempty"`
}

// Hub fans events out to each user's open pages.
type Hub struct {
	mu   sync.Mutex
	subs map[string]map[chan Event]struct{}
}

func NewHub() *Hub { return &Hub{subs: map[string]map[chan Event]struct{}{}} }

const maxStreamsPerUser = 32

func (h *Hub) subscribe(user string) (chan Event, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.subs[user]) >= maxStreamsPerUser {
		return nil, false
	}
	ch := make(chan Event, 64)
	if h.subs[user] == nil {
		h.subs[user] = map[chan Event]struct{}{}
	}
	h.subs[user][ch] = struct{}{}
	return ch, true
}

func (h *Hub) unsubscribe(user string, ch chan Event) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.subs[user], ch)
	if len(h.subs[user]) == 0 {
		delete(h.subs, user)
	}
}

// Publish sends an event to every open page of one user. Slow pages drop events and resync.
func (h *Hub) Publish(user string, e Event) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.subs[user] {
		select {
		case ch <- e:
		default:
			select {
			case ch <- Event{Op: "resync"}:
			default:
			}
		}
	}
}

// PublishAll sends an event to every user (used by retention, which works across users).
func (h *Hub) PublishAll(e Event) {
	h.mu.Lock()
	users := make([]string, 0, len(h.subs))
	for u := range h.subs {
		users = append(users, u)
	}
	h.mu.Unlock()
	for _, u := range users {
		h.Publish(u, e)
	}
}

// events streams Server-Sent Events. The page reads it with fetch (so it can send the vault token).
func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	user := userOf(r).Name
	ch, ok := s.hub.subscribe(user)
	if !ok {
		w.Header().Set("Retry-After", "30")
		http.Error(w, "too many open pages", http.StatusTooManyRequests)
		return
	}
	defer s.hub.unsubscribe(user, ch)

	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	fmt.Fprint(w, ": hello\n\n")
	fl.Flush()

	ping := time.NewTicker(25 * time.Second) // keeps Cloudflare and Traefik from closing an idle stream
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case e := <-ch:
			if t := tokenOf(r); t != nil && e.Kind != "" && !t.AllowsKind(e.Kind) {
				continue
			}
			b, _ := json.Marshal(e)
			fmt.Fprintf(w, "data: %s\n\n", b)
			fl.Flush()
		case <-ping.C:
			fmt.Fprint(w, ": ping\n\n")
			fl.Flush()
		}
	}
}
