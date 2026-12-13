package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows/registry"
)

// The desktop acceptance job supplies the installed binary on a fresh Windows
// runner. Discover it exactly as the "Open Client" action would, then discover
// its private pipe without a path override. This test sends only a status read.
func TestInstalledAdaptiveClient(t *testing.T) {
	want := os.Getenv("CVA_TEST_INSTALLED_EXE")
	if want == "" {
		t.Skip("requires a running NSIS installation on a disposable Windows runner")
	}
	if os.Getenv("RUNNER_ENVIRONMENT") != "github-hosted" || !filepath.IsAbs(want) {
		t.Fatal("expected an absolute program path on a hosted runner")
	}
	got, err := companionPath(filepath.Join(t.TempDir(), "manager.exe"), installedClientDir)
	if err != nil || !strings.EqualFold(got, want) {
		t.Fatalf("installed client path %q, want %q, lookup error %v", got, want, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 18*time.Second)
	defer cancel()
	b := new(bridge)
	for {
		data, code, err := b.call(ctx, []byte(statusRequest))
		if err == nil && code == 200 && managerStatus(data) {
			return
		}
		select {
		case <-ctx.Done():
			t.Fatalf("installed client did not answer status, code %d, error %v", code, err)
		case <-time.After(2100 * time.Millisecond):
		}
	}
}

func makeClientFiles(t *testing.T, dir string, names ...string) {
	t.Helper()
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCompanionPath(t *testing.T) {
	const modern, legacy = "clash-verge-adaptive.exe", "Clash Verge Adaptive.exe"
	const flag, core = "portable.flag", "verge-mihomo-adaptive.exe"
	other := t.TempDir()
	makeClientFiles(t, other, modern, core)
	t.Setenv("PATH", other)
	for _, tt := range []struct {
		name  string
		files []string
		want  string
	}{
		{"current release", []string{flag, core, modern}, modern},
		{"legacy release", []string{flag, core, legacy}, legacy},
		{"prefer current", []string{flag, core, legacy, modern}, modern},
		{"reject client on PATH", []string{flag, core}, ""},
		{"require core", []string{flag, modern}, ""},
		{"require portable marker", []string{core, modern}, ""},
		{"reject directory", []string{flag, core}, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			makeClientFiles(t, dir, tt.files...)
			if tt.name == "reject directory" {
				if err := os.Mkdir(filepath.Join(dir, modern), 0700); err != nil {
					t.Fatal(err)
				}
			}
			got, err := companionPath(filepath.Join(dir, "自适应规则管理器.exe"), func() (string, error) {
				if tt.name != "require portable marker" {
					t.Fatal("portable copy must never fall back to an installed client")
				}
				return "", os.ErrNotExist
			})
			if tt.want == "" {
				if err == nil || got != "" {
					t.Fatalf("unexpected client %q", got)
				}
				return
			}
			if err != nil || got != filepath.Join(dir, tt.want) {
				t.Fatalf("client = %q, err = %v", got, err)
			}
		})
	}
	if _, err := companionPath("manager.exe", nil); err == nil {
		t.Fatal("relative executable path allowed")
	}
}

func TestInstalledCompanion(t *testing.T) {
	const exe, core = "clash-verge-adaptive.exe", "verge-mihomo-adaptive.exe"
	manager := t.TempDir()
	// No portable marker. Even a complete pair here and on PATH is ineligible.
	makeClientFiles(t, manager, exe, core)
	t.Setenv("PATH", manager)
	for _, tt := range []struct {
		name, field, value string
		files              []string
		want               bool
	}{
		{"quoted NSIS location", "", "", []string{exe, core}, true},
		{"unquoted custom location", "InstallLocation", "custom", []string{exe, core}, true},
		{"wrong product", "DisplayName", "Clash Verge", []string{exe, core}, false},
		{"wrong publisher", "Publisher", "Other", []string{exe, core}, false},
		{"stock client", "MainBinaryName", "clash-verge.exe", []string{exe, core}, false},
		{"missing binary name", "MainBinaryName", "", []string{exe, core}, false},
		{"missing core", "", "", []string{exe}, false},
		{"stock binary only", "", "", []string{"clash-verge.exe", core}, false},
		{"old portable name only", "", "", []string{"Clash Verge Adaptive.exe", core}, false},
		{"missing location", "InstallLocation", "", nil, false},
		{"relative", "InstallLocation", `..\client`, nil, false},
		{"drive relative", "InstallLocation", `C:client`, nil, false},
		{"root", "InstallLocation", `C:\`, nil, false},
		{"UNC", "InstallLocation", `\\example.invalid\share\client`, nil, false},
		{"device path", "InstallLocation", `\\?\C:\client`, nil, false},
		{"unbalanced quote", "InstallLocation", `"C:\client`, nil, false},
		{"command line", "InstallLocation", `"C:\client" --run`, nil, false},
		{"traversal", "InstallLocation", manager + `\other\..`, nil, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			dir := filepath.Join(t.TempDir(), "程序 目录")
			if err := os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
			makeClientFiles(t, dir, tt.files...)
			values := map[string]string{
				"DisplayName":     "Clash Verge Adaptive",
				"Publisher":       "Clash Verge Adaptive contributors",
				"MainBinaryName":  exe,
				"InstallLocation": `"` + dir + `"`,
			}
			if tt.field != "" {
				values[tt.field] = tt.value
				if tt.value == "custom" {
					values[tt.field] = dir + `\`
				}
			}
			lookup := func() (string, error) {
				return nsisClientDir(func(field string) (string, uint32, error) {
					if value := values[field]; value != "" {
						return value, registry.SZ, nil
					}
					return "", 0, os.ErrNotExist
				})
			}
			got, err := companionPath(filepath.Join(manager, "manager.exe"), lookup)
			if tt.want {
				if err != nil || got != filepath.Join(dir, exe) {
					t.Fatalf("installed client = %q, err = %v", got, err)
				}
			} else if err == nil || got != "" {
				t.Fatalf("unexpected client %q", got)
			}
		})
	}
}
