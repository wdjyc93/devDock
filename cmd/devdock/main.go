package main

import (
	"context"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"devdock/internal/api"
	"devdock/internal/config"
	redisdriver "devdock/internal/drivers/redis"
	sshdriver "devdock/internal/drivers/ssh"
	sqldriver "devdock/internal/drivers/sql"
	"devdock/internal/storage"
	"devdock/internal/tunnel"
	"devdock/internal/vault"
	"devdock/internal/webui"
)

func main() {
	cfg := config.Config{
		Host:    "127.0.0.1",
		Port:    19820,
		DataDir: config.DefaultDataDir(),
	}
	flag.StringVar(&cfg.Host, "host", cfg.Host, "listen host (default 127.0.0.1)")
	flag.IntVar(&cfg.Port, "port", cfg.Port, "listen port")
	flag.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "local data directory")
	flag.BoolVar(&cfg.DevMode, "dev", false, "run in development mode (disables session token check for local Vite proxy)")
	flag.Parse()

	if !cfg.DevMode {
		cfg.SessionToken = config.GenerateToken()
	}

	cipher, err := vault.NewFromDir(cfg.DataDir)
	if err != nil {
		log.Fatalf("init vault: %v", err)
	}
	store, err := storage.Open(cfg.DataDir, cipher)
	if err != nil {
		log.Fatalf("init store: %v", err)
	}
	defer store.Close()

	tunnelPool := tunnel.NewPool(store)
	defer tunnelPool.CloseAll()

	sqlMgr := sqldriver.NewManager(tunnelPool)
	defer sqlMgr.CloseAll()

	redisMgr := redisdriver.NewManager(tunnelPool)
	defer redisMgr.CloseAll()

	sshMgr := sshdriver.NewManager(tunnelPool)
	defer sshMgr.CloseAll()

	var uiFS fs.FS
	if !cfg.DevMode {
		if sub, err := webui.DistFS(); err == nil {
			uiFS = sub
		}
	}

	srv := api.NewServer(cfg, store, tunnelPool, sqlMgr, redisMgr, sshMgr, uiFS)
	addr := fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)
	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		if cfg.DevMode {
			log.Printf("DevDock API listening at http://%s (dev mode)", addr)
		} else {
			log.Printf("DevDock ready -> http://%s/auth?token=%s", addr, cfg.SessionToken)
		}
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("http server error: %v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	<-sigCh

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(ctx)
}
