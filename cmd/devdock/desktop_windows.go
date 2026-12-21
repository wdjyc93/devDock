//go:build windows

package main

import (
	_ "embed"
	"encoding/binary"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/edge"
	"github.com/wailsapp/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

//go:embed icon_256.png
var embeddedAppIconPNG []byte

var (
	winUser32                         = windows.NewLazySystemDLL("user32.dll")
	winKernel32                       = windows.NewLazySystemDLL("kernel32.dll")
	winOle32                          = windows.NewLazySystemDLL("ole32.dll")
	winShell32                        = windows.NewLazySystemDLL("shell32.dll")
	winDwmapi                         = windows.NewLazySystemDLL("dwmapi.dll")
	procGetModuleHandleW              = winKernel32.NewProc("GetModuleHandleW")
	procCoInitializeEx                = winOle32.NewProc("CoInitializeEx")
	procSetProcessDpiAwarenessContext = winUser32.NewProc("SetProcessDpiAwarenessContext")
	procSetProcessDPIAware            = winUser32.NewProc("SetProcessDPIAware")
	procGetDpiForWindow               = winUser32.NewProc("GetDpiForWindow")
	procRegisterClassExW              = winUser32.NewProc("RegisterClassExW")
	procCreateWindowExW               = winUser32.NewProc("CreateWindowExW")
	procShowWindow                    = winUser32.NewProc("ShowWindow")
	procUpdateWindow                  = winUser32.NewProc("UpdateWindow")
	procSetForegroundWindow           = winUser32.NewProc("SetForegroundWindow")
	procBringWindowToTop              = winUser32.NewProc("BringWindowToTop")
	procDestroyWindow                 = winUser32.NewProc("DestroyWindow")
	procDefWindowProcW                = winUser32.NewProc("DefWindowProcW")
	procGetMessageW                   = winUser32.NewProc("GetMessageW")
	procTranslateMessage              = winUser32.NewProc("TranslateMessage")
	procDispatchMessageW              = winUser32.NewProc("DispatchMessageW")
	procPostMessageW                  = winUser32.NewProc("PostMessageW")
	procPostQuitMessage               = winUser32.NewProc("PostQuitMessage")
	procGetSystemMetrics              = winUser32.NewProc("GetSystemMetrics")
	procLoadCursorW                   = winUser32.NewProc("LoadCursorW")
	procCreateIconFromResourceEx      = winUser32.NewProc("CreateIconFromResourceEx")
	procSendMessageW                  = winUser32.NewProc("SendMessageW")
	procMessageBoxW                   = winUser32.NewProc("MessageBoxW")
	procShellExecuteW                 = winShell32.NewProc("ShellExecuteW")
	procDwmSetWindowAttribute         = winDwmapi.NewProc("DwmSetWindowAttribute")
)

const (
	coinitApartmentThreaded = 0x2
	wsOverlappedWindow      = 0x00CF0000
	swShow                  = 5
	idcArrow                = 32512
	smCxScreen              = 0
	smCyScreen              = 1
	wmDestroy               = 0x0002
	wmMove                  = 0x0003
	wmSize                  = 0x0005
	wmSetFocus              = 0x0007
	wmClose                 = 0x0010
	wmGetMinMaxInfo         = 0x0024
	wmSetIcon               = 0x0080
	wmMoving                = 0x0216
	iconSmall               = 0
	iconBig                 = 1
	mbYesNo                 = 0x00000004
	mbIconError               = 0x00000010
	mbIconInformation         = 0x00000040
	idYes                   = 6
	dwmwaUseImmersiveDark   = 20
	colorWindow             = 5
	lrDefaultColor          = 0x00000000
)

type winWndClassExW struct {
	CbSize        uint32
	Style         uint32
	LpfnWndProc   uintptr
	CbClsExtra    int32
	CbWndExtra    int32
	HInstance     windows.Handle
	HIcon         windows.Handle
	HCursor       windows.Handle
	HbrBackground windows.Handle
	LpszMenuName  *uint16
	LpszClassName *uint16
	HIconSm       windows.Handle
}

type winPoint struct {
	X int32
	Y int32
}

type winMinMaxInfo struct {
	PtReserved     winPoint
	PtMaxSize      winPoint
	PtMaxPosition  winPoint
	PtMinTrackSize winPoint
	PtMaxTrackSize winPoint
}

type winMsg struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      winPoint
}

var (
	activeChromium *edge.Chromium
	activeOnClosed func()
	activeMainHWND uintptr
)

func runDesktopUI(addr string, sessionToken string, dataDir string, headless bool, doneCh <-chan struct{}, onClosed func()) {
	if headless {
		<-doneCh
		return
	}

	launchURL := fmt.Sprintf("http://%s", addr)
	if sessionToken != "" {
		launchURL = fmt.Sprintf("http://%s/auth?token=%s", addr, sessionToken)
	}

	if ver, err := webviewloader.GetAvailableCoreWebView2BrowserVersionString(""); err != nil || ver == "" {
		msg := "检测到当前系统未安装 Microsoft Edge WebView2 运行时，暂时无法显示独立桌面窗口。\n\n点击「是」将使用系统默认浏览器打开 DevDock（关闭前请勿结束后台进程）。"
		if showMessageBox("DevDock", msg, mbYesNo|mbIconInformation) == idYes {
			openExternalURL(launchURL)
			<-doneCh
		} else {
			onClosed()
		}
		return
	}

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	// Initialize apartment-threaded COM for WebView2 on the UI thread.
	_, _, _ = procCoInitializeEx.Call(0, coinitApartmentThreaded)
	enablePerMonitorDPI()

	hInstanceRaw, _, _ := procGetModuleHandleW.Call(0)
	hInstance := windows.Handle(hInstanceRaw)

	className, err := windows.UTF16PtrFromString("DevDockMainWindow")
	if err != nil {
		onClosed()
		return
	}
	windowTitle, err := windows.UTF16PtrFromString("DevDock")
	if err != nil {
		onClosed()
		return
	}

	appIcon := createIconFromPNG(embeddedAppIconPNG, 256, 256)
	smallIcon := createIconFromPNG(embeddedAppIconPNG, 32, 32)
	cursor, _, _ := procLoadCursorW.Call(0, idcArrow)

	wc := winWndClassExW{
		CbSize:        uint32(unsafe.Sizeof(winWndClassExW{})),
		LpfnWndProc:   syscall.NewCallback(devdockWndProc),
		HInstance:     hInstance,
		HIcon:         appIcon,
		HCursor:       windows.Handle(cursor),
		HbrBackground: windows.Handle(colorWindow + 1),
		LpszClassName: className,
		HIconSm:       smallIcon,
	}
	atom, _, _ := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))
	if atom == 0 {
		log.Printf("RegisterClassExW failed")
		openExternalURL(launchURL)
		<-doneCh
		return
	}

	screenW, _, _ := procGetSystemMetrics.Call(smCxScreen)
	screenH, _, _ := procGetSystemMetrics.Call(smCyScreen)
	winW := int32(1380)
	winH := int32(880)
	if screenW > 0 && int32(screenW) < winW+80 {
		winW = int32(screenW) - 80
	}
	if screenH > 0 && int32(screenH) < winH+80 {
		winH = int32(screenH) - 80
	}
	if winW < 960 {
		winW = 960
	}
	if winH < 640 {
		winH = 640
	}
	posX := (int32(screenW) - winW) / 2
	posY := (int32(screenH) - winH) / 2
	if posX < 0 {
		posX = 40
	}
	if posY < 0 {
		posY = 40
	}

	hwnd, _, _ := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(windowTitle)),
		wsOverlappedWindow,
		uintptr(posX),
		uintptr(posY),
		uintptr(winW),
		uintptr(winH),
		0,
		0,
		uintptr(hInstance),
		0,
	)
	if hwnd == 0 {
		log.Printf("CreateWindowExW failed")
		openExternalURL(launchURL)
		<-doneCh
		return
	}

	activeMainHWND = hwnd
	activeOnClosed = onClosed
	if appIcon != 0 {
		_, _, _ = procSendMessageW.Call(hwnd, wmSetIcon, iconBig, uintptr(appIcon))
	}
	if smallIcon != 0 {
		_, _, _ = procSendMessageW.Call(hwnd, wmSetIcon, iconSmall, uintptr(smallIcon))
	}
	applyWindowsTitleBarTheme(hwnd)

	_, _, _ = procShowWindow.Call(hwnd, swShow)
	_, _, _ = procUpdateWindow.Call(hwnd)
	_, _, _ = procBringWindowToTop.Call(hwnd)
	_, _, _ = procSetForegroundWindow.Call(hwnd)

	wvDataDir := filepath.Join(dataDir, "webview2")
	_ = os.MkdirAll(wvDataDir, 0o700)

	chromium := edge.NewChromium()
	chromium.DataPath = wvDataDir
	chromium.SetErrorCallback(func(cbErr error) {
		if cbErr != nil {
			log.Printf("[WebView2] %v", cbErr)
		}
	})
	activeChromium = chromium

	go func() {
		<-doneCh
		if activeMainHWND != 0 {
			_, _, _ = procPostMessageW.Call(activeMainHWND, wmClose, 0, 0)
		}
	}()

	chromium.Embed(hwnd)
	if settings, sErr := chromium.GetSettings(); sErr == nil && settings != nil {
		_ = settings.PutIsStatusBarEnabled(false)
		_ = settings.PutAreDefaultContextMenusEnabled(true)
		_ = settings.PutAreDevToolsEnabled(true)
	}
	chromium.Resize()
	chromium.Navigate(launchURL)

	var msg winMsg
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		_, _, _ = procTranslateMessage.Call(uintptr(unsafe.Pointer(&msg)))
		_, _, _ = procDispatchMessageW.Call(uintptr(unsafe.Pointer(&msg)))
	}

	activeChromium = nil
	activeMainHWND = 0
	if onClosed != nil {
		onClosed()
	}
}

func devdockWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	switch msg {
	case wmGetMinMaxInfo:
		if lParam != 0 {
			mmi := (*winMinMaxInfo)(unsafe.Pointer(lParam))
			scale := windowDPIScale(hwnd)
			mmi.PtMinTrackSize.X = int32(960 * scale)
			mmi.PtMinTrackSize.Y = int32(640 * scale)
		}
		return 0
	case wmSize:
		if activeChromium != nil {
			activeChromium.Resize()
		}
		return 0
	case wmMove, wmMoving:
		if activeChromium != nil {
			_ = activeChromium.NotifyParentWindowPositionChanged()
		}
		return 0
	case wmSetFocus:
		if activeChromium != nil {
			activeChromium.Focus()
		}
		return 0
	case wmClose:
		_, _, _ = procDestroyWindow.Call(hwnd)
		return 0
	case wmDestroy:
		if activeChromium != nil {
			activeChromium.ShuttingDown()
		}
		if activeOnClosed != nil {
			activeOnClosed()
		}
		_, _, _ = procPostQuitMessage.Call(0)
		return 0
	}
	ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return ret
}

func enablePerMonitorDPI() {
	if procSetProcessDpiAwarenessContext.Find() == nil {
		// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 == -4
		perMonitorV2 := ^uintptr(3)
		r, _, _ := procSetProcessDpiAwarenessContext.Call(perMonitorV2)
		if r != 0 {
			return
		}
	}
	if procSetProcessDPIAware.Find() == nil {
		_, _, _ = procSetProcessDPIAware.Call()
	}
}

func windowDPIScale(hwnd uintptr) float64 {
	if procGetDpiForWindow.Find() == nil && hwnd != 0 {
		dpi, _, _ := procGetDpiForWindow.Call(hwnd)
		if dpi >= 96 {
			return float64(dpi) / 96.0
		}
	}
	return 1.0
}

func applyWindowsTitleBarTheme(hwnd uintptr) {
	if procDwmSetWindowAttribute.Find() != nil {
		return
	}
	// Follow Windows AppsUseLightTheme setting when dark theme is active.
	dark := int32(0)
	if k, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`, registry.QUERY_VALUE); err == nil {
		defer k.Close()
		if val, _, gerr := k.GetIntegerValue("AppsUseLightTheme"); gerr == nil && val == 0 {
			dark = 1
		}
	}
	_, _, _ = procDwmSetWindowAttribute.Call(hwnd, dwmwaUseImmersiveDark, uintptr(unsafe.Pointer(&dark)), unsafe.Sizeof(dark))
}

func createIconFromPNG(pngData []byte, w, h int32) windows.Handle {
	if len(pngData) == 0 || procCreateIconFromResourceEx.Find() != nil {
		return 0
	}
	// Ensure valid 4-byte alignment header if needed; PNG bytes start with 0x89 PNG signature.
	_ = binary.LittleEndian
	handle, _, _ := procCreateIconFromResourceEx.Call(
		uintptr(unsafe.Pointer(&pngData[0])),
		uintptr(len(pngData)),
		1,          // TRUE => create icon (not cursor)
		0x00030000, // Windows resource format version
		uintptr(w),
		uintptr(h),
		lrDefaultColor,
	)
	return windows.Handle(handle)
}

func showFatalStartupError(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	log.Print(msg)
	showMessageBox("DevDock 启动失败", msg, mbIconError)
	os.Exit(1)
}

func showMessageBox(title, body string, flags uint32) int32 {
	tPtr, _ := windows.UTF16PtrFromString(title)
	bPtr, _ := windows.UTF16PtrFromString(body)
	ret, _, _ := procMessageBoxW.Call(0, uintptr(unsafe.Pointer(bPtr)), uintptr(unsafe.Pointer(tPtr)), uintptr(flags))
	return int32(ret)
}

func openExternalURL(targetURL string) {
	if procShellExecuteW.Find() != nil {
		return
	}
	verb, _ := windows.UTF16PtrFromString("open")
	urlPtr, _ := windows.UTF16PtrFromString(targetURL)
	_, _, _ = procShellExecuteW.Call(0, uintptr(unsafe.Pointer(verb)), uintptr(unsafe.Pointer(urlPtr)), 0, 0, swShow)
}
