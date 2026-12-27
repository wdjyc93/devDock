//go:build windows

package main

import (
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unicode/utf8"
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
	procGetDpiForSystem               = winUser32.NewProc("GetDpiForSystem")
	procRegisterClassExW              = winUser32.NewProc("RegisterClassExW")
	procCreateWindowExW               = winUser32.NewProc("CreateWindowExW")
	procShowWindow                    = winUser32.NewProc("ShowWindow")
	procUpdateWindow                  = winUser32.NewProc("UpdateWindow")
	procSetForegroundWindow           = winUser32.NewProc("SetForegroundWindow")
	procBringWindowToTop              = winUser32.NewProc("BringWindowToTop")
	procSetWindowPos                  = winUser32.NewProc("SetWindowPos")
	procDestroyWindow                 = winUser32.NewProc("DestroyWindow")
	procDefWindowProcW                = winUser32.NewProc("DefWindowProcW")
	procGetMessageW                   = winUser32.NewProc("GetMessageW")
	procTranslateMessage              = winUser32.NewProc("TranslateMessage")
	procDispatchMessageW              = winUser32.NewProc("DispatchMessageW")
	procPostMessageW                  = winUser32.NewProc("PostMessageW")
	procPostQuitMessage               = winUser32.NewProc("PostQuitMessage")
	procGetSystemMetrics              = winUser32.NewProc("GetSystemMetrics")
	procSystemParametersInfoW         = winUser32.NewProc("SystemParametersInfoW")
	procLoadCursorW                   = winUser32.NewProc("LoadCursorW")
	procCreateIconFromResourceEx      = winUser32.NewProc("CreateIconFromResourceEx")
	procSendMessageW                  = winUser32.NewProc("SendMessageW")
	procMessageBoxW                   = winUser32.NewProc("MessageBoxW")
	procShellExecuteW                 = winShell32.NewProc("ShellExecuteW")
	procDwmSetWindowAttribute         = winDwmapi.NewProc("DwmSetWindowAttribute")
)

const (
	coinitApartmentThreaded     = 0x2
	wsOverlappedWindow          = 0x00CF0000
	swShow                      = 5
	idcArrow                    = 32512
	smCxScreen                  = 0
	smCyScreen                  = 1
	spiGetWorkArea              = 0x0030
	wmDestroy                   = 0x0002
	wmMove                      = 0x0003
	wmSize                      = 0x0005
	wmSetFocus                  = 0x0007
	wmClose                     = 0x0010
	wmGetMinMaxInfo             = 0x0024
	wmSetIcon                   = 0x0080
	wmMoving                    = 0x0216
	wmDpiChanged                = 0x02E0
	swpNoZOrder                 = 0x0004
	swpNoActivate               = 0x0010
	swpFrameChanged             = 0x0020
	swpNoMove                   = 0x0002
	swpNoSize                   = 0x0001
	iconSmall                   = 0
	iconBig                     = 1
	mbYesNo                     = 0x00000004
	mbIconError                 = 0x00000010
	mbIconInformation           = 0x00000040
	idYes                       = 6
	dwmwaUseImmersiveDarkLegacy = 19
	dwmwaUseImmersiveDark       = 20
	colorWindow                 = 5
	lrDefaultColor              = 0x00000000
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

type winRect struct {
	Left   int32
	Top    int32
	Right  int32
	Bottom int32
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

type winBridgeMessage struct {
	Action string `json:"action"`
	Theme  string `json:"theme"`
	Preset string `json:"preset"`
	URL    string `json:"url"`
}

type pendingLocalFile struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Content string `json:"content"`
}

var (
	activeChromium *edge.Chromium
	activeOnClosed func()
	activeMainHWND uintptr
)

func runDesktopUI(addr string, sessionToken string, dataDir string, headless bool, openFilePaths []string, doneCh <-chan struct{}, onClosed func()) {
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

	workArea := primaryWorkArea()
	workW := workArea.Right - workArea.Left
	workH := workArea.Bottom - workArea.Top
	scale := systemDPIScale()

	winW := int32(float64(1380) * scale)
	winH := int32(float64(880) * scale)
	maxW := workW - 40
	maxH := workH - 40
	if maxW > 0 && winW > maxW {
		winW = maxW
	}
	if maxH > 0 && winH > maxH {
		winH = maxH
	}
	minW := clampMinTrack(int32(960*scale), workW)
	minH := clampMinTrack(int32(640*scale), workH)
	if winW < minW {
		winW = minW
	}
	if winH < minH {
		winH = minH
	}
	posX := workArea.Left + (workW-winW)/2
	posY := workArea.Top + (workH-winH)/2
	if posX < workArea.Left {
		posX = workArea.Left
	}
	if posY < workArea.Top {
		posY = workArea.Top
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
	initialDark := isWindowsDarkTheme()
	applyWindowsTitleBarDark(hwnd, initialDark)

	_, _, _ = procShowWindow.Call(hwnd, swShow)
	_, _, _ = procUpdateWindow.Call(hwnd)
	_, _, _ = procBringWindowToTop.Call(hwnd)
	_, _, _ = procSetForegroundWindow.Call(hwnd)

	wvDataDir := filepath.Join(dataDir, "webview2")
	_ = os.MkdirAll(wvDataDir, 0o700)

	chromium := edge.NewChromium()
	chromium.DataPath = wvDataDir
	chromium.SetPermission(edge.CoreWebView2PermissionKindClipboardRead, edge.CoreWebView2PermissionStateAllow)
	chromium.SetErrorCallback(func(cbErr error) {
		if cbErr != nil {
			log.Printf("[WebView2] %v", cbErr)
		}
	})
	chromium.MessageCallback = func(message string, _ *edge.ICoreWebView2, _ *edge.ICoreWebView2WebMessageReceivedEventArgs) {
		handleWebViewBridgeMessage(hwnd, chromium, message)
	}
	activeChromium = chromium

	go func() {
		<-doneCh
		if activeMainHWND != 0 {
			_, _, _ = procPostMessageW.Call(activeMainHWND, wmClose, 0, 0)
		}
	}()

	chromium.Embed(hwnd)
	applyWebViewBackground(chromium, initialDark, "")
	if settings, sErr := chromium.GetSettings(); sErr == nil && settings != nil {
		_ = settings.PutIsStatusBarEnabled(false)
		_ = settings.PutAreDefaultContextMenusEnabled(true)
		_ = settings.PutAreDevToolsEnabled(true)
	}
	chromium.Init(buildWindowsInitScript(loadPendingLocalFiles(openFilePaths)))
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
			wa := primaryWorkArea()
			mmi.PtMinTrackSize.X = clampMinTrack(int32(960*scale), wa.Right-wa.Left)
			mmi.PtMinTrackSize.Y = clampMinTrack(int32(640*scale), wa.Bottom-wa.Top)
		}
		return 0
	case wmDpiChanged:
		if lParam != 0 {
			suggested := (*winRect)(unsafe.Pointer(lParam))
			_, _, _ = procSetWindowPos.Call(
				hwnd,
				0,
				uintptr(suggested.Left),
				uintptr(suggested.Top),
				uintptr(suggested.Right-suggested.Left),
				uintptr(suggested.Bottom-suggested.Top),
				swpNoZOrder|swpNoActivate,
			)
			if activeChromium != nil {
				activeChromium.Resize()
			}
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

func handleWebViewBridgeMessage(hwnd uintptr, chromium *edge.Chromium, raw string) {
	var msg winBridgeMessage
	if err := json.Unmarshal([]byte(raw), &msg); err != nil {
		return
	}
	switch msg.Action {
	case "setTheme":
		isDark := strings.ToLower(strings.TrimSpace(msg.Theme)) != "light"
		applyWindowsTitleBarDark(hwnd, isDark)
		applyWebViewBackground(chromium, isDark, msg.Preset)
	case "openExternal":
		u, err := url.Parse(strings.TrimSpace(msg.URL))
		if err != nil {
			return
		}
		scheme := strings.ToLower(u.Scheme)
		if scheme != "http" && scheme != "https" {
			return
		}
		openExternalURL(u.String())
	}
}

func applyWebViewBackground(chromium *edge.Chromium, isDark bool, preset string) {
	if chromium == nil {
		return
	}
	switch strings.ToLower(strings.TrimSpace(preset)) {
	case "daylight":
		chromium.SetBackgroundColour(236, 238, 242, 255)
	case "graphite":
		chromium.SetBackgroundColour(24, 25, 28, 255)
	case "telemetry":
		chromium.SetBackgroundColour(7, 11, 20, 255)
	case "aurora":
		chromium.SetBackgroundColour(8, 13, 22, 255)
	default:
		if isDark {
			chromium.SetBackgroundColour(9, 9, 11, 255)
		} else {
			chromium.SetBackgroundColour(236, 238, 242, 255)
		}
	}
}

func loadPendingLocalFiles(paths []string) []pendingLocalFile {
	const maxFileSize = 5 * 1024 * 1024
	var files []pendingLocalFile
	for _, raw := range paths {
		p := strings.Trim(strings.TrimSpace(raw), "\"")
		if p == "" {
			continue
		}
		info, err := os.Stat(p)
		if err != nil || info.IsDir() || info.Size() > maxFileSize {
			continue
		}
		data, err := os.ReadFile(p)
		if err != nil || !utf8.Valid(data) {
			continue
		}
		files = append(files, pendingLocalFile{
			Name:    filepath.Base(p),
			Path:    p,
			Content: string(data),
		})
	}
	return files
}

func buildWindowsInitScript(files []pendingLocalFile) string {
	var b strings.Builder
	b.WriteString(`(function(){
  try {
    document.documentElement.dataset.devdockNative = 'windows';
    var isExternal = function(href) {
      if (!href) return false;
      try {
        var u = new URL(href, window.location.href);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        var h = u.hostname.toLowerCase();
        return h !== '127.0.0.1' && h !== 'localhost';
      } catch (e) { return false; }
    };
    var openExt = function(href) {
      if (window.chrome && window.chrome.webview) {
        window.chrome.webview.postMessage(JSON.stringify({ action: 'openExternal', url: href }));
        return true;
      }
      return false;
    };
    document.addEventListener('click', function(ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!el) return;
      var href = el.getAttribute('href');
      if (isExternal(href) && openExt(new URL(href, window.location.href).href)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    }, true);
    var origOpen = window.open;
    window.open = function(url) {
      if (typeof url === 'string' && isExternal(url) && openExt(new URL(url, window.location.href).href)) {
        return null;
      }
      return origOpen ? origOpen.apply(window, arguments) : null;
    };
  } catch (e) {}
})();`)
	if len(files) > 0 {
		if raw, err := json.Marshal(files); err == nil {
			b.WriteString("\n(function(){var f=")
			b.Write(raw)
			b.WriteString(";window.__devdockPendingFiles=(window.__devdockPendingFiles||[]).concat(f);})();")
		}
	}
	return b.String()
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

func systemDPIScale() float64 {
	if procGetDpiForSystem.Find() == nil {
		dpi, _, _ := procGetDpiForSystem.Call()
		if dpi >= 96 {
			return float64(dpi) / 96.0
		}
	}
	return 1.0
}

func windowDPIScale(hwnd uintptr) float64 {
	if procGetDpiForWindow.Find() == nil && hwnd != 0 {
		dpi, _, _ := procGetDpiForWindow.Call(hwnd)
		if dpi >= 96 {
			return float64(dpi) / 96.0
		}
	}
	return systemDPIScale()
}

func primaryWorkArea() winRect {
	var r winRect
	if procSystemParametersInfoW.Find() == nil {
		ok, _, _ := procSystemParametersInfoW.Call(spiGetWorkArea, 0, uintptr(unsafe.Pointer(&r)), 0)
		if ok != 0 && r.Right > r.Left && r.Bottom > r.Top {
			return r
		}
	}
	w, _, _ := procGetSystemMetrics.Call(smCxScreen)
	h, _, _ := procGetSystemMetrics.Call(smCyScreen)
	return winRect{Left: 0, Top: 0, Right: int32(w), Bottom: int32(h)}
}

func clampMinTrack(desired, workSpan int32) int32 {
	if desired < 640 {
		desired = 640
	}
	if workSpan > 0 && desired > workSpan-40 {
		clamped := workSpan - 40
		if clamped >= 480 {
			return clamped
		}
	}
	return desired
}

func isWindowsDarkTheme() bool {
	if k, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`, registry.QUERY_VALUE); err == nil {
		defer k.Close()
		if val, _, gerr := k.GetIntegerValue("AppsUseLightTheme"); gerr == nil {
			return val == 0
		}
	}
	return true
}

func applyWindowsTitleBarDark(hwnd uintptr, isDark bool) {
	if hwnd == 0 || procDwmSetWindowAttribute.Find() != nil {
		return
	}
	dark := int32(0)
	if isDark {
		dark = 1
	}
	hr, _, _ := procDwmSetWindowAttribute.Call(hwnd, dwmwaUseImmersiveDark, uintptr(unsafe.Pointer(&dark)), unsafe.Sizeof(dark))
	if int32(hr) < 0 {
		_, _, _ = procDwmSetWindowAttribute.Call(hwnd, dwmwaUseImmersiveDarkLegacy, uintptr(unsafe.Pointer(&dark)), unsafe.Sizeof(dark))
	}
	_, _, _ = procSetWindowPos.Call(hwnd, 0, 0, 0, 0, 0, swpNoMove|swpNoSize|swpNoZOrder|swpNoActivate|swpFrameChanged)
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
