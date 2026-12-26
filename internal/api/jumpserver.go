package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"devdock/internal/jumpserver"
	"devdock/internal/storage"
)

const jumpServerProvider = "jumpserver"

func (s *Server) getJumpServerConfig() (jumpserver.Config, jumpserver.Secret, bool, bool, error) {
	var cfg jumpserver.Config
	var sec jumpserver.Secret
	exists, hasSecret, err := s.store.GetIntegration(jumpServerProvider, &cfg, &sec)
	return cfg, sec, exists, hasSecret, err
}

func (s *Server) getOrCreateJumpServerClient(cfg jumpserver.Config, sec jumpserver.Secret) (*jumpserver.Client, error) {
	sig := fmt.Sprintf("%s|%s|%s|%v|%s|%v", strings.TrimRight(cfg.BaseURL, "/"), sec.KeyID, sec.SecretKey, cfg.SkipTLSVerify, strings.TrimSpace(cfg.ProxyURL), cfg.ShouldPreferReusable())
	s.jmsMu.Lock()
	defer s.jmsMu.Unlock()
	if s.jmsClient != nil && s.jmsClientSig == sig {
		return s.jmsClient, nil
	}
	cli, err := jumpserver.NewClient(cfg, sec)
	if err != nil {
		return nil, err
	}
	s.jmsClient = cli
	s.jmsClientSig = sig
	return cli, nil
}

func (s *Server) handleParseConnectionText(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	parsed := jumpserver.ParseConnectionText(body.Text)
	writeJSON(w, http.StatusOK, parsed)
}

func (s *Server) handleJumpServerGetConfig(w http.ResponseWriter, r *http.Request) {
	cfg, sec, exists, hasSecret, err := s.getJumpServerConfig()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !exists && cfg.BaseURL == "" {
		cfg.BaseURL = "https://jumpserver.xjjk.com"
		cfg.SkipTLSVerify = true
	}
	maskedKeyID := ""
	if len(sec.KeyID) > 6 {
		maskedKeyID = sec.KeyID[:4] + "****" + sec.KeyID[len(sec.KeyID)-2:]
	} else if sec.KeyID != "" {
		maskedKeyID = "****"
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"configured":      exists && hasSecret && cfg.BaseURL != "" && sec.KeyID != "" && sec.SecretKey != "",
		"base_url":        cfg.BaseURL,
		"default_env_id":  cfg.DefaultEnvID,
		"skip_tls_verify": cfg.SkipTLSVerify,
		"proxy_url":       cfg.ProxyURL,
		"prefer_reusable": cfg.ShouldPreferReusable(),
		"key_id_masked":   maskedKeyID,
		"has_secret":      hasSecret && sec.SecretKey != "",
	})
}

func (s *Server) handleJumpServerSaveConfig(w http.ResponseWriter, r *http.Request) {
	var body struct {
		BaseURL        string `json:"base_url"`
		DefaultEnvID   string `json:"default_env_id"`
		SkipTLSVerify  bool   `json:"skip_tls_verify"`
		ProxyURL       string `json:"proxy_url"`
		PreferReusable bool   `json:"prefer_reusable"`
		KeyID          string `json:"key_id"`
		SecretKey      string `json:"secret_key"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	_, oldSec, _, _, err := s.getJumpServerConfig()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	newSec := oldSec
	if strings.TrimSpace(body.KeyID) != "" {
		newSec.KeyID = strings.TrimSpace(body.KeyID)
	}
	if strings.TrimSpace(body.SecretKey) != "" {
		newSec.SecretKey = strings.TrimSpace(body.SecretKey)
	}
	baseURL := strings.TrimRight(strings.TrimSpace(body.BaseURL), "/")
	if baseURL == "" {
		writeError(w, http.StatusBadRequest, "JumpServer 地址不能为空")
		return
	}
	if newSec.KeyID == "" || newSec.SecretKey == "" {
		writeError(w, http.StatusBadRequest, "请填写 Access Key ID 与 Secret")
		return
	}

	cfg := jumpserver.Config{
		BaseURL:        baseURL,
		DefaultEnvID:   body.DefaultEnvID,
		SkipTLSVerify:  body.SkipTLSVerify,
		ProxyURL:       strings.TrimSpace(body.ProxyURL),
		PreferReusable: jumpserver.BoolPtr(body.PreferReusable),
	}
	enc, err := s.store.EncryptSecretJSON(newSec)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.store.SaveIntegration(jumpServerProvider, cfg, enc); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.jmsMu.Lock()
	s.jmsClient = nil
	s.jmsClientSig = ""
	s.jmsMu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleJumpServerTest(w http.ResponseWriter, r *http.Request) {
	var body struct {
		BaseURL       string `json:"base_url"`
		SkipTLSVerify bool   `json:"skip_tls_verify"`
		ProxyURL      string `json:"proxy_url"`
		KeyID         string `json:"key_id"`
		SecretKey     string `json:"secret_key"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)

	savedCfg, savedSec, _, _, err := s.getJumpServerConfig()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	cfg := savedCfg
	sec := savedSec
	if strings.TrimSpace(body.BaseURL) != "" {
		cfg.BaseURL = strings.TrimSpace(body.BaseURL)
		cfg.SkipTLSVerify = body.SkipTLSVerify
		cfg.ProxyURL = strings.TrimSpace(body.ProxyURL)
	}
	if strings.TrimSpace(body.KeyID) != "" {
		sec.KeyID = strings.TrimSpace(body.KeyID)
	}
	if strings.TrimSpace(body.SecretKey) != "" {
		sec.SecretKey = strings.TrimSpace(body.SecretKey)
	}

	cli, err := s.getOrCreateJumpServerClient(cfg, sec)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	prof, err := cli.VerifyProfile(ctx)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"profile": prof,
	})
}

func (s *Server) handleJumpServerListAssets(w http.ResponseWriter, r *http.Request) {
	cfg, sec, exists, _, err := s.getJumpServerConfig()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !exists || sec.KeyID == "" || sec.SecretKey == "" {
		writeError(w, http.StatusBadRequest, "请先保存 JumpServer 地址与 Access Key")
		return
	}
	cli, err := s.getOrCreateJumpServerClient(cfg, sec)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	search := r.URL.Query().Get("search")
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	assets, err := cli.ListPermAssets(ctx, search)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	// Populate accounts, port, and db_name for assets that omitted embedded details (bounded concurrency)
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)
	maxEnrich := len(assets)
	if maxEnrich > 40 {
		maxEnrich = 40
	}
	for i := 0; i < maxEnrich; i++ {
		if len(assets[i].Accounts) > 0 && assets[i].Port > 0 {
			continue
		}
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if det, derr := cli.GetAssetDetail(ctx, assets[idx].ID); derr == nil {
				if len(det.Accounts) > 0 {
					assets[idx].Accounts = det.Accounts
				}
				if det.Port > 0 {
					assets[idx].Port = det.Port
				}
				if det.Protocol != "" {
					assets[idx].Protocol = det.Protocol
				}
				if det.DBName != "" && assets[idx].DBName == "" {
					assets[idx].DBName = det.DBName
				}
			}
		}(i)
	}
	wg.Wait()
	writeJSON(w, http.StatusOK, map[string]any{"assets": assets})
}

func (s *Server) handleJumpServerImport(w http.ResponseWriter, r *http.Request) {
	var body struct {
		EnvID   string `json:"env_id"`
		MFACode string `json:"mfa_code"`
		Items   []struct {
			AssetID   string `json:"asset_id"`
			AssetName string `json:"asset_name"`
			Type      string `json:"type"` // mysql | redis | es | ssh
			Protocol  string `json:"protocol"`
			Account   string `json:"account"`
			DBName    string `json:"db_name"`
			Address   string `json:"address"`
			Port      int    `json:"port"`
		} `json:"items"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Items) == 0 || body.EnvID == "" {
		writeError(w, http.StatusBadRequest, "请选择目标环境与至少一个资产")
		return
	}

	cfg, sec, exists, _, err := s.getJumpServerConfig()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !exists || sec.KeyID == "" || sec.SecretKey == "" {
		writeError(w, http.StatusBadRequest, "请先配置 JumpServer Access Key")
		return
	}
	cli, err := s.getOrCreateJumpServerClient(cfg, sec)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	// Check if MFA needs verification once upfront when user provided code
	if strings.TrimSpace(body.MFACode) != "" {
		if err := cli.VerifyMFA(ctx, body.MFACode); err != nil {
			writeJSON(w, http.StatusPreconditionRequired, map[string]any{
				"mfa_required": true,
				"error":        err.Error(),
			})
			return
		}
	}

	existingConns, _ := s.store.ListConnections("")
	var created []storage.Connection
	var updated []storage.Connection

	for _, item := range body.Items {
		proto := strings.ToLower(strings.TrimSpace(item.Protocol))
		if proto == "" {
			proto = item.Type
		}
		account := strings.TrimSpace(item.Account)
		if account == "" {
			account = "root"
		}

		creds, err := cli.IssueConnectionToken(ctx, item.AssetID, account, proto, "")
		if err != nil {
			var mfaErr *jumpserver.MFARequiredError
			if errors.As(err, &mfaErr) {
				writeJSON(w, http.StatusPreconditionRequired, map[string]any{
					"mfa_required": true,
					"error":        mfaErr.Error(),
					"imported":     len(created) + len(updated),
				})
				return
			}
			writeError(w, http.StatusBadGateway, fmt.Sprintf("签发 %s 连接令牌失败: %v", item.AssetName, err))
			return
		}

		dbName := creds.Database
		if dbName == "" {
			dbName = item.DBName
		}

		connCfg := storage.ConnectionConfig{
			Host:                     creds.Host,
			Port:                     creds.Port,
			Username:                 creds.Username,
			Database:                 dbName,
			ReadOnly:                 true,
			Notes:                    fmt.Sprintf("JumpServer: %s (%s)", item.AssetName, account),
			JumpServerAssetID:        item.AssetID,
			JumpServerAssetName:      item.AssetName,
			JumpServerAccount:        account,
			JumpServerProtocol:       proto,
			JumpServerTokenExpiresAt: creds.DateExpired,
			JumpServerTokenReusable:  creds.IsReusable,
		}
		if item.Type == "ssh" {
			connCfg.AuthType = "password"
		}

		in := storage.ConnectionInput{
			EnvID:    body.EnvID,
			Type:     item.Type,
			Name:     item.AssetName,
			Config:   connCfg,
			Password: creds.Password,
		}

		// Update existing JumpServer-bound connection in the same env instead of duplicating
		var match *storage.Connection
		for i := range existingConns {
			c := &existingConns[i]
			if c.EnvID == body.EnvID &&
				c.Config.JumpServerAssetID == item.AssetID &&
				c.Config.JumpServerAccount == account {
				match = c
				break
			}
		}

		if match != nil {
			in.Name = match.Name
			in.TunnelID = match.TunnelID
			up, err := s.store.UpdateConnection(match.ID, in)
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			s.evictAllDrivers(match.ID)
			updated = append(updated, up)
		} else {
			cr, err := s.store.CreateConnection(in)
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			created = append(created, cr)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"created": created,
		"updated": updated,
	})
}

func (s *Server) lockJumpServerConn(connID string) *sync.Mutex {
	s.jmsRefreshMu.Lock()
	defer s.jmsRefreshMu.Unlock()
	if s.jmsRefreshLocks == nil {
		s.jmsRefreshLocks = make(map[string]*sync.Mutex)
	}
	mu, ok := s.jmsRefreshLocks[connID]
	if !ok {
		mu = &sync.Mutex{}
		s.jmsRefreshLocks[connID] = mu
	}
	return mu
}

func (s *Server) refreshJumpServerConnection(ctx context.Context, connID, mfaCode string) (storage.Connection, storage.ConnectionSecret, error) {
	mu := s.lockJumpServerConn(connID)
	mu.Lock()
	defer mu.Unlock()

	conn, oldSec, err := s.store.GetConnectionWithSecret(connID)
	if err != nil {
		return storage.Connection{}, storage.ConnectionSecret{}, err
	}
	if conn.Config.JumpServerAssetID == "" {
		return storage.Connection{}, storage.ConnectionSecret{}, errors.New("该连接未绑定 JumpServer 资产，请使用「粘贴更新凭证」")
	}
	// If another concurrent request just refreshed this connection within 3s, reuse it instead of issuing duplicate tokens.
	if strings.TrimSpace(mfaCode) == "" && time.Since(conn.UpdatedAt) < 3*time.Second {
		return conn, oldSec, nil
	}

	cfg, sec, exists, _, err := s.getJumpServerConfig()
	if err != nil {
		return storage.Connection{}, storage.ConnectionSecret{}, err
	}
	if !exists || sec.KeyID == "" || sec.SecretKey == "" {
		return storage.Connection{}, storage.ConnectionSecret{}, errors.New("请先在 JumpServer 接入配置中保存 Access Key")
	}
	cli, err := s.getOrCreateJumpServerClient(cfg, sec)
	if err != nil {
		return storage.Connection{}, storage.ConnectionSecret{}, err
	}

	proto := conn.Config.JumpServerProtocol
	if proto == "" {
		proto = conn.Type
	}
	account := conn.Config.JumpServerAccount
	if account == "" {
		account = conn.Config.Username
	}

	creds, err := cli.IssueConnectionToken(ctx, conn.Config.JumpServerAssetID, account, proto, mfaCode)
	if err != nil {
		return storage.Connection{}, storage.ConnectionSecret{}, err
	}

	nextCfg := conn.Config
	nextCfg.Host = creds.Host
	nextCfg.Port = creds.Port
	nextCfg.Username = creds.Username
	if nextCfg.Database == "" && creds.Database != "" {
		nextCfg.Database = creds.Database
	}
	nextCfg.JumpServerTokenExpiresAt = creds.DateExpired
	nextCfg.JumpServerTokenReusable = creds.IsReusable

	updated, err := s.store.UpdateConnection(conn.ID, storage.ConnectionInput{
		EnvID:      conn.EnvID,
		Type:       conn.Type,
		Name:       conn.Name,
		TunnelID:   conn.TunnelID,
		Config:     nextCfg,
		Password:   creds.Password,
		Token:      oldSec.Token,
		PrivateKey: oldSec.PrivateKey,
		Passphrase: oldSec.Passphrase,
	})
	if err != nil {
		return storage.Connection{}, storage.ConnectionSecret{}, err
	}

	nextSec := oldSec
	nextSec.Password = creds.Password
	s.evictAllDrivers(conn.ID)
	return updated, nextSec, nil
}

func isJumpServerAuthOrTokenError(err error) bool {
	if err == nil {
		return false
	}
	return isJumpServerAuthMessage(err.Error())
}

func isJumpServerAuthMessage(msg string) bool {
	lower := strings.ToLower(msg)
	for _, pat := range []string{
		"access denied",
		"token expired",
		"token invalid",
		"invalid token",
		"token is invalid",
		"connection token",
		"wrongpass",
		"invalid username-password",
		"authentication failed",
		"unable to authenticate",
		"noauth",
		"err auth",
		"auth failed",
		"unauthorized",
		"expired",
		"无效",
		"过期",
	} {
		if strings.Contains(lower, pat) {
			return true
		}
	}
	return false
}

func (s *Server) writeJumpServerMFARequired(w http.ResponseWriter, conn storage.Connection, msg string) {
	writeJSON(w, http.StatusPreconditionRequired, map[string]any{
		"mfa_required":               true,
		"jumpserver_connection_id":   conn.ID,
		"jumpserver_connection_name": conn.Name,
		"error":                      msg,
	})
}

// tryRenewJumpServerOnError silently refreshes an expired JumpServer token when an auth error occurs.
// If MFA is required, it writes a 428 JSON challenge and sets written=true.
func (s *Server) tryRenewJumpServerOnError(
	w http.ResponseWriter,
	ctx context.Context,
	conn storage.Connection,
	sec storage.ConnectionSecret,
	opErr error,
) (storage.Connection, storage.ConnectionSecret, bool, bool) {
	if conn.Config.JumpServerAssetID == "" || !isJumpServerAuthOrTokenError(opErr) {
		return conn, sec, false, false
	}
	rcCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	upConn, upSec, rerr := s.refreshJumpServerConnection(rcCtx, conn.ID, "")
	if rerr != nil {
		var mfaErr *jumpserver.MFARequiredError
		if errors.As(rerr, &mfaErr) {
			s.writeJumpServerMFARequired(w, conn, "JumpServer 连接令牌已过期，请输入 MFA 动态码自动续期")
			return conn, sec, false, true
		}
		return conn, sec, false, false
	}
	w.Header().Set("X-DevDock-JumpServer-Refreshed", "1")
	return upConn, upSec, true, false
}

func (s *Server) handleJumpServerRefreshConnection(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		MFACode string `json:"mfa_code"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)

	conn, _, err := s.store.GetConnectionWithSecret(id)
	if err != nil {
		writeError(w, http.StatusNotFound, "连接不存在")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	updated, _, err := s.refreshJumpServerConnection(ctx, id, body.MFACode)
	if err != nil {
		var mfaErr *jumpserver.MFARequiredError
		if errors.As(err, &mfaErr) {
			s.writeJumpServerMFARequired(w, conn, mfaErr.Error())
			return
		}
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}

	w.Header().Set("X-DevDock-JumpServer-Refreshed", "1")
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"connection": updated,
	})
}

func (s *Server) evictAllDrivers(connID string) {
	if s.sqlMgr != nil {
		s.sqlMgr.Evict(connID)
	}
	if s.redis != nil {
		s.redis.Evict(connID)
	}
	if s.sshMgr != nil {
		s.sshMgr.Evict(connID)
	}
	if s.esMgr != nil {
		s.esMgr.Evict(connID)
	}
}
