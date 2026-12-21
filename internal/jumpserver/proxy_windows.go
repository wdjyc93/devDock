//go:build windows

package jumpserver

import (
	"net/http"
	"net/url"
	"strings"

	"golang.org/x/sys/windows/registry"
)

func detectSystemProxyFunc() func(*http.Request) (*url.URL, error) {
	k, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Internet Settings`, registry.QUERY_VALUE)
	if err != nil {
		return nil
	}
	defer k.Close()

	enabled, _, err := k.GetIntegerValue("ProxyEnable")
	if err != nil || enabled == 0 {
		return nil
	}
	serverRaw, _, err := k.GetStringValue("ProxyServer")
	if err != nil || strings.TrimSpace(serverRaw) == "" {
		return nil
	}
	overrideRaw, _, _ := k.GetStringValue("ProxyOverride")

	proxyURL := parseWindowsProxyServer(serverRaw)
	if proxyURL == nil {
		return nil
	}
	overrides := parseWindowsProxyOverrides(overrideRaw)

	return func(req *http.Request) (*url.URL, error) {
		if envProxy, err := http.ProxyFromEnvironment(req); err == nil && envProxy != nil {
			return envProxy, nil
		}
		if req != nil && req.URL != nil && shouldBypassWindowsProxy(req.URL.Hostname(), overrides) {
			return nil, nil
		}
		return proxyURL, nil
	}
}
