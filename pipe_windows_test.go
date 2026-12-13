package main

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/tailscale/go-winio"
)

func TestDiscoveryAndPipeHTTP(t *testing.T) {
	name := fmt.Sprintf("%sbridge-test-%d", pipePrefix, os.Getpid())
	l, err := winio.ListenPipe(name, nil)
	if err != nil {
		t.Fatal(err)
	}
	var legacy atomic.Int32
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch legacy.Load() {
		case 1:
			http.NotFound(w, r)
			return
		case 2:
			_, _ = io.WriteString(w, `{"active":true}`)
			return
		}
		if r.Method != "POST" || r.URL.Path != "/adaptive/manager" {
			t.Errorf("unexpected API path %v", r.URL.Path)
		}
		_, _ = io.WriteString(w, `{"active":false,"rules":[],"history":[]}`)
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
}
