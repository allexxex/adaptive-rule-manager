package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var user32 = syscall.NewLazyDLL("user32.dll")
var shell32 = syscall.NewLazyDLL("shell32.dll")
var kernel32 = syscall.NewLazyDLL("kernel32.dll")
var windowHandle atomic.Uintptr

const managerWindow = "AdaptiveRuleManagerWindow"
const reopenMessage = 0x8002

func reopenExisting() bool {
	h, _, _ := user32.NewProc("FindWindowW").Call(uintptr(unsafe.Pointer(wide(managerWindow))), 0)
	if h == 0 {
		return false
	}
	ok, _, _ := user32.NewProc("PostMessageW").Call(h, reopenMessage, 0, 0)
	return ok != 0
}

func wide(s string) *uint16 { p, _ := syscall.UTF16PtrFromString(s); return p }

const (
	clientProduct    = "Clash Verge Adaptive"
	clientExecutable = "clash-verge-adaptive.exe"
	clientKey        = `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\` + clientProduct
)

// The x64 NSIS perMachine installer writes this product-specific HKLM record.
// Never execute an uninstall command, expand environment values or probe PATH.
func installedClientDir() (string, error) {
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, clientKey, registry.QUERY_VALUE|registry.WOW64_64KEY)
	if err != nil {
		return "", err
	}
	defer key.Close()
	return nsisClientDir(key.GetStringValue)
}

func nsisClientDir(read func(string) (string, uint32, error)) (string, error) {
	for _, field := range []struct{ name, want string }{
		{"DisplayName", clientProduct},
		{"Publisher", "Clash Verge Adaptive contributors"},
		{"MainBinaryName", clientExecutable},
	} {
		value, kind, err := read(field.name)
		if err != nil || kind != registry.SZ || value != field.want {
			return "", os.ErrInvalid
		}
	}
	dir, kind, err := read("InstallLocation")
	if err != nil || kind != registry.SZ {
		return "", os.ErrInvalid
	}
	if len(dir) >= 2 && dir[0] == '"' && dir[len(dir)-1] == '"' {
		dir = dir[1 : len(dir)-1]
	}
	dir = strings.TrimSuffix(dir, `\`)
	if len(dir) <= 3 || len(filepath.VolumeName(dir)) != 2 || !filepath.IsAbs(dir) ||
		filepath.Clean(dir) != dir || !filepath.IsLocal(dir[3:]) || strings.ContainsAny(dir, "\"%\x00") {
		return "", os.ErrInvalid
	}
	root, err := windows.UTF16PtrFromString(dir[:3])
	if err != nil || windows.GetDriveType(root) != windows.DRIVE_FIXED {
		return "", os.ErrInvalid
	}
	// Check each component before descending through a possible junction.
	for i := 3; i <= len(dir); i++ {
		if i != len(dir) && dir[i] != '\\' {
			continue
		}
		if dir[i-1] == '.' || dir[i-1] == ' ' {
			return "", os.ErrInvalid
		}
		path, err := windows.UTF16PtrFromString(dir[:i])
		if err != nil {
			return "", err
		}
		attr, err := windows.GetFileAttributes(path)
		if err != nil || attr&windows.FILE_ATTRIBUTE_DIRECTORY == 0 || attr&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return "", os.ErrInvalid
		}
	}
	return dir, nil
}

func regularFile(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return os.ErrInvalid
	}
	return nil
}

func companionPath(self string, lookup func() (string, error)) (string, error) {
	if !filepath.IsAbs(self) {
		return "", os.ErrInvalid
	}
	dir := filepath.Dir(self)
	names := []string{clientExecutable}
	// A portable marker pins this copy, even if its files are incomplete.
	if err := regularFile(filepath.Join(dir, "portable.flag")); err == nil {
		names = append(names, "Clash Verge Adaptive.exe")
	} else if os.IsNotExist(err) {
		dir, err = lookup()
		if err != nil {
			return "", err
		}
	} else {
		return "", err
	}
	if err := regularFile(filepath.Join(dir, "verge-mihomo-adaptive.exe")); err != nil {
		return "", err
	}
	for _, name := range names {
		path := filepath.Join(dir, name)
		if err := regularFile(path); err == nil {
			return path, nil
		} else if !os.IsNotExist(err) {
			return "", err
		}
	}
	return "", os.ErrNotExist
}

func openCompanion() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	path, err := companionPath(self, installedClientDir)
	if err != nil {
		return err
	}
	cmd := exec.Command(path)
	cmd.Dir = filepath.Dir(path)
	if err = cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func openWindow(url string) {
	for _, base := range []string{os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramFiles"), os.Getenv("LOCALAPPDATA")} {
		path := filepath.Join(base, "Microsoft", "Edge", "Application", "msedge.exe")
		if _, err := os.Stat(path); err == nil {
			cmd := exec.Command(path, "--app="+url, "--window-size=1320,900")
			if cmd.Start() == nil {
				go func() { _ = cmd.Wait() }()
				return
			}
		}
	}
	shell32.NewProc("ShellExecuteW").Call(0, uintptr(unsafe.Pointer(wide("open"))), uintptr(unsafe.Pointer(wide(url))), 0, 0, 1)
}

func showError(message string) {
	user32.NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(wide(message))), uintptr(unsafe.Pointer(wide("自适应规则管理器"))), 0x10)
}

type windowClass struct {
	Size, Style                        uint32
	Proc                               uintptr
	ClassExtra, WindowExtra            int32
	Instance, Icon, Cursor, Background uintptr
	Menu, Class                        *uint16
	SmallIcon                          uintptr
}
type point struct{ X, Y int32 }
type message struct {
	Window  uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Point   point
	Private uint32
}
type notifyIcon struct {
	Size                uint32
	Window              uintptr
	ID, Flags, Callback uint32
	Icon                uintptr
	Tip                 [128]uint16
	State, StateMask    uint32
	Info                [256]uint16
	Timeout             uint32
	Title               [64]uint16
	InfoFlags           uint32
	GUID                [16]byte
	BalloonIcon         uintptr
}

func stopTray() {
	if h := windowHandle.Load(); h != 0 {
		user32.NewProc("PostMessageW").Call(h, 0x0010, 0, 0)
	}
}

func runTray(open func(), quit func(), done <-chan struct{}) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	instance, _, _ := kernel32.NewProc("GetModuleHandleW").Call(0)
	icon, _, _ := user32.NewProc("LoadIconW").Call(instance, 1)
	if icon == 0 {
		icon, _, _ = user32.NewProc("LoadIconW").Call(0, 32512)
	}
	className := wide(managerWindow)
	var nid notifyIcon
	taskbarCreated, _, _ := user32.NewProc("RegisterWindowMessageW").Call(uintptr(unsafe.Pointer(wide("TaskbarCreated"))))
	callback := syscall.NewCallback(func(hwnd uintptr, msg uint32, wparam, lparam uintptr) uintptr {
		switch msg {
		case reopenMessage:
			open()
			return 0
		case 0x8001:
			switch uint32(lparam) {
			case 0x0203:
				open()
			case 0x0205:
				menu, _, _ := user32.NewProc("CreatePopupMenu").Call()
				user32.NewProc("AppendMenuW").Call(menu, 0, 1, uintptr(unsafe.Pointer(wide("打开规则管理器"))))
				user32.NewProc("AppendMenuW").Call(menu, 0x800, 0, 0)
				user32.NewProc("AppendMenuW").Call(menu, 0, 2, uintptr(unsafe.Pointer(wide("退出管理器"))))
				var p point
				user32.NewProc("GetCursorPos").Call(uintptr(unsafe.Pointer(&p)))
				user32.NewProc("SetForegroundWindow").Call(hwnd)
				selected, _, _ := user32.NewProc("TrackPopupMenu").Call(menu, 0x100|0x2, uintptr(p.X), uintptr(p.Y), 0, hwnd, 0)
				user32.NewProc("DestroyMenu").Call(menu)
				if selected == 1 {
					open()
				}
				if selected == 2 {
					quit()
				}
			}
			return 0
		case 0x0010:
			shell32.NewProc("Shell_NotifyIconW").Call(2, uintptr(unsafe.Pointer(&nid)))
			user32.NewProc("DestroyWindow").Call(hwnd)
			return 0
		case 0x0002:
			windowHandle.Store(0)
			user32.NewProc("PostQuitMessage").Call(0)
			return 0
		}
		if msg == uint32(taskbarCreated) {
			shell32.NewProc("Shell_NotifyIconW").Call(0, uintptr(unsafe.Pointer(&nid)))
			return 0
		}
		value, _, _ := user32.NewProc("DefWindowProcW").Call(hwnd, uintptr(msg), wparam, lparam)
		return value
	})
	wc := windowClass{Proc: callback, Instance: instance, Class: className, Icon: icon}
	wc.Size = uint32(unsafe.Sizeof(wc))
	registered, _, _ := user32.NewProc("RegisterClassExW").Call(uintptr(unsafe.Pointer(&wc)))
	if registered == 0 {
		<-done
		return
	}
	hwnd, _, _ := user32.NewProc("CreateWindowExW").Call(0, uintptr(unsafe.Pointer(className)), uintptr(unsafe.Pointer(wide("自适应规则管理器"))), 0, 0, 0, 0, 0, 0, 0, instance, 0)
	if hwnd == 0 {
		<-done
		return
	}
	windowHandle.Store(hwnd)
	nid = notifyIcon{Window: hwnd, ID: 1, Flags: 1 | 2 | 4, Callback: 0x8001, Icon: icon}
	nid.Size = uint32(unsafe.Sizeof(nid))
	tip, _ := syscall.UTF16FromString("自适应规则管理器 · 双击打开")
	copy(nid.Tip[:], tip)
	shell32.NewProc("Shell_NotifyIconW").Call(0, uintptr(unsafe.Pointer(&nid)))
	select {
	case <-done:
		stopTray()
	default:
	}
	var msg message
	for {
		result, _, _ := user32.NewProc("GetMessageW").Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if result == 0 || int32(result) == -1 {
			break
		}
		user32.NewProc("TranslateMessage").Call(uintptr(unsafe.Pointer(&msg)))
		user32.NewProc("DispatchMessageW").Call(uintptr(unsafe.Pointer(&msg)))
	}
	quit()
}
