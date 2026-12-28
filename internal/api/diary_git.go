package api

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"devdock/internal/storage"
)

const (
	maxDiscoveredGitRepos = 24
	maxGitCommitsPerDay   = 40
)

var skippedGitWalkDirs = map[string]bool{
	".git":         true,
	"node_modules": true,
	"vendor":       true,
	".venv":        true,
	"venv":         true,
	"dist":         true,
	"build":        true,
	"bin":          true,
	"target":       true,
	".idea":        true,
	".vscode":      true,
}

func hasGitDir(dir string) bool {
	_, err := os.Stat(filepath.Join(dir, ".git"))
	return err == nil
}

// discoverGitRepos expands configured paths (each can be a git repo directly or a parent
// workspace directory containing repos up to 2 levels deep).
func discoverGitRepos(configuredPaths []string) []string {
	seen := make(map[string]bool)
	repos := make([]string, 0, len(configuredPaths))

	addRepo := func(p string) {
		clean := filepath.Clean(p)
		if !seen[clean] && len(repos) < maxDiscoveredGitRepos {
			seen[clean] = true
			repos = append(repos, clean)
		}
	}

	var scan func(dir string, depth int)
	scan = func(dir string, depth int) {
		if len(repos) >= maxDiscoveredGitRepos || depth > 2 {
			return
		}
		if hasGitDir(dir) {
			addRepo(dir)
			return
		}
		if depth == 2 {
			return
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, e := range entries {
			if len(repos) >= maxDiscoveredGitRepos {
				break
			}
			if !e.IsDir() {
				continue
			}
			name := e.Name()
			if strings.HasPrefix(name, ".") || skippedGitWalkDirs[name] {
				continue
			}
			scan(filepath.Join(dir, name), depth+1)
		}
	}

	for _, raw := range configuredPaths {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		expanded, err := expandUserPath(trimmed)
		if err != nil {
			continue
		}
		info, err := os.Stat(expanded)
		if err != nil || !info.IsDir() {
			continue
		}
		scan(expanded, 0)
	}
	return repos
}

func detectDefaultGitAuthor(ctx context.Context, repoDir string) string {
	for _, key := range []string{"user.email", "user.name"} {
		cmdCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
		args := []string{"config", "--get", key}
		if repoDir != "" {
			args = append([]string{"-C", repoDir}, args...)
		}
		out, err := exec.CommandContext(cmdCtx, "git", args...).Output()
		cancel()
		if err == nil {
			val := strings.TrimSpace(string(out))
			if val != "" {
				return val
			}
		}
	}
	return ""
}

func collectDailyGitCommits(ctx context.Context, configuredPaths []string, authorOverride, dateStr string) []storage.DiaryWorkGitItem {
	if len(configuredPaths) == 0 {
		return []storage.DiaryWorkGitItem{}
	}
	if _, err := exec.LookPath("git"); err != nil {
		return []storage.DiaryWorkGitItem{}
	}
	localDay, err := time.ParseInLocation("2006-01-02", dateStr, time.Local)
	if err != nil {
		return []storage.DiaryWorkGitItem{}
	}
	repos := discoverGitRepos(configuredPaths)
	if len(repos) == 0 {
		return []storage.DiaryWorkGitItem{}
	}

	sinceStr := localDay.Format(time.RFC3339)
	untilStr := localDay.AddDate(0, 0, 1).Add(-time.Second).Format(time.RFC3339)
	globalAuthor := strings.TrimSpace(authorOverride)
	if globalAuthor == "" {
		globalAuthor = detectDefaultGitAuthor(ctx, "")
	}

	type commitWithTS struct {
		item storage.DiaryWorkGitItem
		ts   time.Time
	}

	var (
		mu      sync.Mutex
		wg      sync.WaitGroup
		sem     = make(chan struct{}, 6)
		all     []commitWithTS
		seenKey = make(map[string]bool)
	)

	for _, repoPath := range repos {
		wg.Add(1)
		go func(rp string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			author := strings.TrimSpace(authorOverride)
			if author == "" {
				author = detectDefaultGitAuthor(ctx, rp)
				if author == "" {
					author = globalAuthor
				}
			}

			cmdCtx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
			defer cancel()

			args := []string{
				"-C", rp,
				"log", "--all", "--no-merges",
				"--since=" + sinceStr,
				"--until=" + untilStr,
				"--format=COMMIT%x1f%h%x1f%aI%x1f%s",
				"--shortstat",
			}
			if author != "" {
				args = append(args, "--author="+author)
			}
			out, cmdErr := exec.CommandContext(cmdCtx, "git", args...).Output()
			if cmdErr != nil || len(out) == 0 {
				return
			}

			repoName := filepath.Base(rp)
			lines := strings.Split(string(out), "\n")
			var cur *commitWithTS
			flush := func() {
				if cur == nil {
					return
				}
				dedup := repoName + "|" + cur.item.Hash
				mu.Lock()
				if !seenKey[dedup] {
					seenKey[dedup] = true
					all = append(all, *cur)
				}
				mu.Unlock()
				cur = nil
			}

			for _, line := range lines {
				trimmed := strings.TrimSpace(line)
				if trimmed == "" {
					continue
				}
				if strings.HasPrefix(trimmed, "COMMIT\x1f") {
					flush()
					parts := strings.SplitN(trimmed, "\x1f", 4)
					if len(parts) < 4 {
						continue
					}
					hash := strings.TrimSpace(parts[1])
					isoTime := strings.TrimSpace(parts[2])
					subject := strings.TrimSpace(parts[3])
					if hash == "" || subject == "" {
						continue
					}
					parsedTS, _ := time.Parse(time.RFC3339, isoTime)
					hhmm := parsedTS.In(time.Local).Format("15:04")
					if parsedTS.IsZero() {
						hhmm = ""
					}
					cur = &commitWithTS{
						item: storage.DiaryWorkGitItem{
							Repo:    repoName,
							Hash:    hash,
							Time:    hhmm,
							Subject: subject,
						},
						ts: parsedTS,
					}
				} else if cur != nil && (strings.Contains(trimmed, "changed") || strings.Contains(trimmed, "insertion") || strings.Contains(trimmed, "deletion")) {
					cur.item.Stats = trimmed
				}
			}
			flush()
		}(repoPath)
	}
	wg.Wait()

	sort.Slice(all, func(i, j int) bool {
		if !all[i].ts.Equal(all[j].ts) {
			return all[i].ts.After(all[j].ts)
		}
		return all[i].item.Repo < all[j].item.Repo
	})

	if len(all) > maxGitCommitsPerDay {
		all = all[:maxGitCommitsPerDay]
	}
	res := make([]storage.DiaryWorkGitItem, len(all))
	for i, c := range all {
		res[i] = c.item
	}
	return res
}
