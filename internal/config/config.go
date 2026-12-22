package config

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
)

const (
	AppVersion = "0.2.17"
	GitHubRepo = "wdjyc93/devDock"
)

type Config struct {
	Host         string
	Port         int
	DataDir      string
	DevMode      bool
	SessionToken string
	OpenBrowser  bool
}

func DefaultDataDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ".devdock"
	}
	return filepath.Join(home, ".devdock")
}

func GenerateToken() string {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "devdock-fallback-token"
	}
	return hex.EncodeToString(buf)
}
