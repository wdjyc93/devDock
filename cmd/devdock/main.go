package main

import (
	"context"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"devdock/internal/ai"
	"devdock/internal/api"
	"devdock/internal/config"
	esdriver "devdock/internal/drivers/es"
	kafkadriver "devdock/internal/drivers/kafka"
	rabbitmqdriver "devdock/internal/drivers/rabbitmq"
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
	var headless bool
	flag.StringVar(&cfg.Host, "host", cfg.Host, "listen host (default 127.0.0.1)")
	flag.IntVar(&cfg.Port, "port", cfg.Port, "listen port")
	flag.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "local data directory")
	flag.BoolVar(&cfg.DevMode, "dev", false, "run in development mode (disables session token check for local Vite proxy)")
	flag.IntVar(&parentPID, "parent-pid", 0, "exit cleanly when parent process terminates")
	flag.BoolVar(&headless, "headless", false, "run HTTP server only without opening desktop window")
	flag.Parse()

	portExplicit := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "port" {
			portExplicit = true
		}
	})

	if !cfg.DevMode {
		cfg.SessionToken = config.GenerateToken()
	}

	cipher, err := vault.NewFromDir(cfg.DataDir)
	if err != nil {
		showFatalStartupError("初始化本地密钥库失败: %v", err)
	}
	store, err := storage.Open(cfg.DataDir, cipher)
	if err != nil {
		showFatalStartupError("初始化本地数据库失败: %v", err)
	}
	defer store.Close()

	if cfg.DataDir == config.DefaultDataDir() {
		if migrated, mErr := store.MigrateLegacyWebKitSQLState(""); mErr != nil {
			log.Printf("legacy WebKit SQL state migration warning: %v", mErr)
		} else if migrated > 0 {
			log.Printf("migrated legacy WebKit SQL workspace state for %d connections", migrated)
		}
	}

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

	kafkaMgr := kafkadriver.NewManager(tunnelPool)
	defer kafkaMgr.CloseAll()

	rabbitMgr := rabbitmqdriver.NewManager(tunnelPool)
	defer rabbitMgr.CloseAll()

	aiSvc := ai.NewService(cfg.DataDir)
	defer aiSvc.Close()

	var uiFS fs.FS
	if !cfg.DevMode {
		if sub, err := webui.DistFS(); err == nil {
			uiFS = sub
		}
	}

	srv := api.NewServer(cfg, store, tunnelPool, sqlMgr, redisMgr, sshMgr, esMgr, kafkaMgr, rabbitMgr, aiSvc, uiFS)
	ln, actualAddr, err := listenLocal(cfg.Host, cfg.Port, portExplicit)
	if err != nil {
		showFatalStartupError("绑定本地端口失败: %v", err)
	}
	httpSrv := &http.Server{
		Addr:              actualAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		if cfg.DevMode {
			log.Printf("DevDock API listening at http://%s (dev mode)", actualAddr)
		} else {
			log.Printf("DevDock ready -> http://%s/auth?token=%s", actualAddr, cfg.SessionToken)
		}
		if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
			log.Fatalf("http server error: %v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	doneCh := make(chan struct{}, 1)
	triggerDone := func() {
		select {
		case doneCh <- struct{}{}:
		default:
		}
	}
	go func() {
		<-sigCh
		triggerDone()
	}()
	srv.SetShutdownFunc(triggerDone)

	if parentPID > 0 {
		go func() {
			ticker := time.NewTicker(2 * time.Second)
			defer ticker.Stop()
			for range ticker.C {
				if os.Getppid() != parentPID {
					triggerDone()
					return
				}
			}
		}()
	}

	runDesktopUI(actualAddr, cfg.SessionToken, cfg.DataDir, headless, flag.Args(), doneCh, triggerDone)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(ctx)
}

func listenLocal(host string, port int, strict bool) (net.Listener, string, error) {
	addr := fmt.Sprintf("%s:%d", host, port)
	ln, err := net.Listen("tcp", addr)
	if err == nil || strict {
		if ln != nil {
			return ln, ln.Addr().String(), nil
		}
		return nil, "", err
	}
	for candidate := port + 1; candidate <= port+30; candidate++ {
		if tryLn, tryErr := net.Listen("tcp", fmt.Sprintf("%s:%d", host, candidate)); tryErr == nil {
			return tryLn, tryLn.Addr().String(), nil
		}
	}
	ln, err = net.Listen("tcp", fmt.Sprintf("%s:0", host))
	if err != nil {
		return nil, "", err
	}
	return ln, ln.Addr().String(), nil
}
