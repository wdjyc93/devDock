package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"time"

	"devdock/internal/config"
)

type UpdateCheckResult struct {
	CurrentVersion string `json:"current_version"`
	LatestVersion  string `json:"latest_version"`
	HasUpdate      bool   `json:"has_update"`
	ReleaseURL     string `json:"release_url"`
	DownloadURL    string `json:"download_url"`
	AssetName      string `json:"asset_name,omitempty"`
	Notes          string `json:"notes,omitempty"`
	PublishedAt    string `json:"published_at,omitempty"`
}

type githubRelease struct {
	TagName     string `json:"tag_name"`
	HTMLURL     string `json:"html_url"`
	Body        string `json:"body"`
	PublishedAt string `json:"published_at"`
	Assets      []struct {
		Name               string `json:"name"`
		BrowserDownloadURL string `json:"browser_download_url"`
	} `json:"assets"`
}

func (s *Server) handleCheckUpdate(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	apiURL := fmt.Sprintf("https://api.github.com/repos/%s/releases/latest", config.GitHubRepo)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiURL, nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "DevDock/"+config.AppVersion)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		writeError(w, http.StatusBadGateway, "无法连接 GitHub 检查更新："+err.Error())
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		writeJSON(w, http.StatusOK, UpdateCheckResult{
			CurrentVersion: config.AppVersion,
			LatestVersion:  config.AppVersion,
			HasUpdate:      false,
			ReleaseURL:     fmt.Sprintf("https://github.com/%s/releases", config.GitHubRepo),
		})
		return
	}
	if resp.StatusCode != http.StatusOK {
		writeError(w, http.StatusBadGateway, fmt.Sprintf("GitHub API 返回异常状态 (%d)", resp.StatusCode))
		return
	}

	var rel githubRelease
	if err := json.NewDecoder(resp.Body).Decode(&rel); err != nil {
		writeError(w, http.StatusBadGateway, "解析版本信息失败："+err.Error())
		return
	}

	latest := strings.TrimPrefix(strings.TrimSpace(rel.TagName), "v")
	result := UpdateCheckResult{
		CurrentVersion: config.AppVersion,
		LatestVersion:  latest,
		HasUpdate:      isNewerVersion(latest, config.AppVersion),
		ReleaseURL:     rel.HTMLURL,
		DownloadURL:    rel.HTMLURL,
		Notes:          strings.TrimSpace(rel.Body),
		PublishedAt:    rel.PublishedAt,
	}

	for _, a := range rel.Assets {
		lower := strings.ToLower(a.Name)
		switch runtime.GOOS {
		case "darwin":
			if strings.HasSuffix(lower, ".dmg") {
				result.DownloadURL = a.BrowserDownloadURL
				result.AssetName = a.Name
			}
		case "windows":
			if strings.HasSuffix(lower, ".exe") {
				result.DownloadURL = a.BrowserDownloadURL
				result.AssetName = a.Name
			}
		}
	}

	writeJSON(w, http.StatusOK, result)
}

func isNewerVersion(latest, current string) bool {
	l := parseSemverParts(latest)
	c := parseSemverParts(current)
	for i := 0; i < 3; i++ {
		if l[i] != c[i] {
			return l[i] > c[i]
		}
	}
	return false
}

func parseSemverParts(v string) [3]int {
	var parts [3]int
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	if idx := strings.IndexAny(v, "-+"); idx >= 0 {
		v = v[:idx]
	}
	segs := strings.Split(v, ".")
	for i := 0; i < 3 && i < len(segs); i++ {
		n, err := strconv.Atoi(strings.TrimSpace(segs[i]))
		if err == nil && n >= 0 {
			parts[i] = n
		}
	}
	return parts
}
