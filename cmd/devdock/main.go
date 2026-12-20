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

	"devdock/internal/ai"
	"devdock/internal/api"
	"devdock/internal/config"
	esdriver "devdock/internal/drivers/es"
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
	var parentPID int
	flag.StringVar(&cfg.Host, "host", cfg.Host, "listen host (default 127.0.0.1)")
	flag.IntVar(&cfg.Port, "port", cfg.Port, "listen port")
	flag.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "local data directory")
	flag.BoolVar(&cfg.DevMode, "dev", false, "run in development mode (disables session token check for local Vite proxy)")
	flag.IntVar(&parentPID, "parent-pid", 0, "exit cleanly when parent process terminates")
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

	esMgr := esdriver.NewManager(tunnelPool)
	defer esMgr.CloseAll()

	aiSvc := ai.NewService(cfg.DataDir)

	var uiFS fs.FS
	if !cfg.DevMode {
		if sub, err := webui.DistFS(); err == nil {
			uiFS = sub
		}
	}

	srv := api.NewServer(cfg, store, tunnelPool, sqlMgr, redisMgr, sshMgr, esMgr, aiSvc, uiFS)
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

	doneCh := make(chan struct{}, 1)
	go func() {
		<-sigCh
		select {
		case doneCh <- struct{}{}:
		default:
		}
	}()

	if parentPID > 0 {
		go func() {
			ticker := time.NewTicker(2 * time.Second)
			defer ticker.Stop()
			for range ticker.C {
				if os.Getppid() != parentPID {
					select {
					case doneCh <- struct{}{}:
					default:
					}
					return
				}
			}
		}()
	}

	<-doneCh

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(ctx)
}
