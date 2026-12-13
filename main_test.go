package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestManagerProtocolBoundary(t *testing.T) {
	for _, payload := range []string{
		`{"rules":[],"history":[],"capabilities":{"protocol":1}}`,
		`{"rules":[],"history":[],"capabilities":{"protocol":3}}`,
		`{"rules":null,"history":[],"capabilities":{"protocol":2}}`,
		`{"rules":[],"history":{},"capabilities":{"protocol":2}}`,
	} {
		if managerStatus([]byte(payload)) {
			t.Fatal("unsupported response accepted")
		}
	}
	if managerStatus([]byte(`{"active":true,"rules":[],"history":[]}`)) {
		t.Fatal("legacy manager must not be presented as a publishing-compatible core")
	}
	if !managerStatus([]byte(`{"rules":[],"history":[],"capabilities":{"protocol":2}}`)) {
		t.Fatal("supported manager protocol rejected")
	}
}

func TestCommandBoundary(t *testing.T) {
	for _, action := range []string{"upsert", "delete", "undo", "probe", "clear-history"} {
		if !validCommand([]byte(`{"action":"` + action + `"}`)) {
			t.Fatal(action)
		}
	}
	for _, payload := range []string{`{}`, `not json`, `{"action":"publish"}`, `{"action":"status"}`, `{"action":"bind"}`} {
		if validCommand([]byte(payload)) {
			t.Fatal("unexpected action forwarded")
		}
	}
}

func TestLocalSessionBoundary(t *testing.T) {
	a := &app{token: "test-token", host: "127.0.0.1:3456", files: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })}
	for _, tt := range []struct {
		name, host, origin, path, token string
		want                            int
	}{
		{"no-session", a.host, "", "/api/status", "", 401},
		{"wrong-host", "evil.test", "", "/api/status", "test-token", 403},
		{"cross-origin", a.host, "https://evil.test", "/api/status", "test-token", 403},
		{"static shell", a.host, "", "/", "", 204},
		{"authenticated", a.host, "", "/api/unsupported", "test-token", 404},
		{"bad-token", a.host, "", "/api/export", "wrong", 401},
		{"query cannot authenticate", a.host, "", "/api/status?token=test-token", "", 401},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "http://"+tt.host+tt.path, nil)
			r.Header.Set("Origin", tt.origin)
			r.Header.Set("X-Manager-Session", tt.token)
			w := httptest.NewRecorder()
			a.ServeHTTP(w, r)
			if w.Code != tt.want {
				t.Fatalf("got %d want %d", w.Code, tt.want)
			}
		})
	}
}
