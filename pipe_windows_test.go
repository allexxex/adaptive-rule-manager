package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"io"
	"net/http"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/tailscale/go-winio"
)

func TestDiscoveryAndPipeHTTP(t *testing.T) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("%sbridge-test-%x", pipePrefix, nonce)
	l, err := winio.ListenPipe(name, nil)
	if err != nil {
		t.Fatal(err)
	}
	var legacy atomic.Int32
	var unsupportedWrites atomic.Int32
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if legacy.Load() != 0 && string(body) != statusRequest {
			unsupportedWrites.Add(1)
		}
		switch legacy.Load() {
		case 1:
			http.NotFound(w, r)
			return
		case 2:
			_, _ = io.WriteString(w, `{"active":true}`)
			return
		case 3:
			_, _ = io.WriteString(w, `{"active":true,"rules":[],"history":[],"capabilities":{"protocol":1}}`)
			return
		}
		if r.Method != "POST" || r.URL.Path != "/adaptive/manager" {
			t.Errorf("unexpected API path %v", r.URL.Path)
		}
		_, _ = io.WriteString(w, `{"active":false,"rules":[],"history":[],"capabilities":{"protocol":2}}`)
	})}
	go srv.Serve(l)
	defer srv.Close()
	if !slices.Contains(discoverPipes(), name) {
		t.Fatal("cannot discover companion pipe")
	}
	b := bridge{fixed: name}
	_, code, err := b.call(context.Background(), []byte(`{"action":"status"}`))
	if err != nil || code != 200 {
		t.Fatalf("unusable pipe: %v, status %d", err, code)
	}
	for _, kind := range []int32{1, 2} {
		legacy.Store(kind)
		if _, code, err := b.call(context.Background(), []byte(statusRequest)); code != 503 || err == nil || b.client != nil {
			t.Fatalf("legacy response %d did not invalidate pipe", kind)
		}
		legacy.Store(0)
		if _, code, err := b.call(context.Background(), []byte(statusRequest)); code != 200 || err != nil {
			t.Fatal("did not reconnect after paired core returned")
		}
	}
	legacy.Store(3)
	if _, code, _ := b.call(context.Background(), []byte(`{"action":"undo"}`)); code != 503 || unsupportedWrites.Load() != 0 {
		t.Fatal("command forwarded after an incompatible core took over a cached pipe")
	}
}
