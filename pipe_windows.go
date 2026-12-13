package main

import (
	"context"
	"net"
	"net/http"
	"time"

	"github.com/tailscale/go-winio"
)

func pipeClient(path string) *http.Client {
	return &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}, Transport: &http.Transport{
		DialContext:       func(ctx context.Context, _, _ string) (net.Conn, error) { return winio.DialPipeContext(ctx, path) },
		DisableKeepAlives: true,
	}}
}
