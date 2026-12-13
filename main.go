package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

//go:embed web/*
var assets embed.FS

const pipePrefix = `\\.\pipe\verge-mihomo-adaptive-local-`

type bridge struct {
	mu       sync.Mutex
	fixed    string
	client   *http.Client
	lastScan time.Time
}

const statusRequest = `{"action":"status"}`

func managerStatus(data []byte) bool {
	var s struct {
		Rules   json.RawMessage `json:"rules"`
		History json.RawMessage `json:"history"`
	}
	return json.Unmarshal(data, &s) == nil && len(s.Rules) > 0 && s.Rules[0] == '[' && len(s.History) > 0 && s.History[0] == '['
}

func (b *bridge) call(ctx context.Context, payload []byte) ([]byte, int, error) {
	b.mu.Lock()
	if b.client == nil {
		paths := []string{b.fixed}
		if b.fixed == "" {
			if time.Since(b.lastScan) < 2*time.Second {
				b.mu.Unlock()
				return nil, 503, errors.New("未找到配套内核，请先启动配套的 Clash Verge Adaptive")
			}
			b.lastScan = time.Now()
			paths = discoverPipes()
		}
		var foundClient *http.Client
		for _, path := range paths {
			client := pipeClient(path)
			probeCtx, cancel := context.WithTimeout(ctx, 900*time.Millisecond)
			data, code, err := coreCall(probeCtx, client, []byte(statusRequest))
			cancel()
			if err == nil && code == 200 && managerStatus(data) {
				if foundClient != nil {
					b.mu.Unlock()
					return nil, 503, errors.New("检测到多个配套内核，请关闭多余的 Adaptive 实例")
				}
				foundClient = client
			}
		}
		b.client = foundClient
	}
	client := b.client
	b.mu.Unlock()
	if client == nil {
		return nil, 503, errors.New("未找到支持规则管理的内核，请启动本次配套版本")
	}
	data, code, err := coreCall(ctx, client, payload)
	// A different client version may have taken over the same pipe. Invalidate
	// it for the next poll and never replay a possibly committed change.
	if err != nil || code == 404 || code == 405 || (string(payload) == statusRequest && (code != 200 || !managerStatus(data))) {
		b.mu.Lock()
		if b.client == client {
			b.client = nil
		}
		b.mu.Unlock()
		return nil, 503, errors.New("与配套内核的连接已断开，正在等待重新连接")
	}
	return data, code, nil
}

func discoverPipes() []string {
	entries, err := os.ReadDir(`\\.\pipe\`)
	if err != nil {
		return nil
	}
	var paths []string
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), "verge-mihomo-adaptive-local-") {
			paths = append(paths, `\\.\pipe\`+entry.Name())
		}
	}
	sort.Strings(paths)
	return paths
}

func coreCall(ctx context.Context, client *http.Client, data []byte) ([]byte, int, error) {
	req, err := http.NewRequestWithContext(ctx, "POST", "http://localhost/adaptive/manager", strings.NewReader(string(data)))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	return body, resp.StatusCode, err
}

type app struct {
	bridge *bridge
	token  string
	host   string
	quit   func()
	files  http.Handler
}

func (a *app) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
	if r.Host != a.host {
		http.Error(w, "Invalid host", 403)
		return
	}
	if origin := r.Header.Get("Origin"); origin != "" && origin != "http://"+a.host {
		http.Error(w, "Invalid origin", 403)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/") && !secureEqual(r.Header.Get("X-Manager-Session"), a.token) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "请双击规则管理器的托盘图标重新打开窗口"})
		return
	}
	if r.URL.Path == "/api/open-client" && r.Method == "POST" {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		if err := openCompanion(); err != nil {
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "无法打开配套客户端，请完整解压便携包，并检查同目录的程序和 portable.flag。"})
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
		return
	}
	if r.URL.Path == "/api/shutdown" && r.Method == "POST" {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
		go func() { time.Sleep(150 * time.Millisecond); a.quit() }()
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/") {
		payload := []byte(statusRequest)
		switch {
		case (r.URL.Path == "/api/status" || r.URL.Path == "/api/export") && r.Method == "GET":
		case r.URL.Path == "/api/command" && r.Method == "POST":
			if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
				http.Error(w, "JSON required", 415)
				return
			}
			var err error
			payload, err = io.ReadAll(http.MaxBytesReader(w, r.Body, 128<<10))
			if err != nil || !json.Valid(payload) {
				http.Error(w, "Invalid request", 400)
				return
			}
		default:
			http.NotFound(w, r)
			return
		}
		data, code, err := a.bridge.call(r.Context(), payload)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		if err != nil {
			w.WriteHeader(503)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error(), "offline": true})
			return
		}
		if r.URL.Path == "/api/export" && code == 200 {
			var status map[string]json.RawMessage
			if json.Unmarshal(data, &status) != nil || status["error"] != nil || string(status["active"]) != "true" {
				http.Error(w, "没有可读取的自适应规则，请检查当前节点和规则状态", http.StatusConflict)
				return
			}
			data, _ = json.MarshalIndent(map[string]any{"version": 1, "exportedAt": time.Now().UTC(), "scope": status["scope"], "node": status["node"], "rules": status["rules"]}, "", "  ")
			w.Header().Set("Content-Disposition", `attachment; filename="adaptive-rules.json"`)
		}
		w.WriteHeader(code)
		_, _ = w.Write(data)
		return
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		http.Error(w, "Method not allowed", 405)
		return
	}
	a.files.ServeHTTP(w, r)
}

func secureEqual(a, b string) bool {
	return a != "" && subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

func main() {
	pipe := flag.String("pipe", "", "Explicit Adaptive named pipe")
	noOpen := flag.Bool("no-open", false, "Do not open the window")
	ready := flag.String("ready-file", "", "Write local test readiness information")
	flag.Parse()
	if !*noOpen && reopenExisting() {
		return
	}
	if *pipe != "" && !strings.HasPrefix(*pipe, pipePrefix) {
		showError("仅支持配套 Adaptive 内核的本机控制管道")
		return
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		showError(err.Error())
		return
	}
	var secret [32]byte
	if _, err = rand.Read(secret[:]); err != nil {
		showError(err.Error())
		return
	}
	token := hex.EncodeToString(secret[:])
	webFS, _ := fs.Sub(assets, "web")
	done := make(chan struct{})
	var once sync.Once
	quit := func() { once.Do(func() { close(done); stopTray() }) }
	host := listener.Addr().String()
	url := "http://" + host + "/#" + token
	handler := &app{bridge: &bridge{fixed: *pipe}, token: token, host: host, quit: quit, files: http.FileServer(http.FS(webFS))}
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 35 * time.Second, IdleTimeout: 60 * time.Second}
	go func() { _ = server.Serve(listener); quit() }()
	if *ready != "" {
		data, _ := json.Marshal(map[string]any{"url": url, "pid": os.Getpid()})
		_ = os.WriteFile(*ready, data, 0600)
	}
	if !*noOpen {
		openWindow(url)
	}
	go func() { <-done; _ = server.Close() }()
	runTray(func() { openWindow(url) }, quit, done)
	if *ready != "" {
		_ = os.Remove(*ready)
	}
}
