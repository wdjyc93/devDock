package api

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"devdock/internal/ai"
	"devdock/internal/config"
	esdriver "devdock/internal/drivers/es"
	kafkadriver "devdock/internal/drivers/kafka"
	rabbitmqdriver "devdock/internal/drivers/rabbitmq"
	redisdriver "devdock/internal/drivers/redis"
	sshdriver "devdock/internal/drivers/ssh"
	sqldriver "devdock/internal/drivers/sql"
	"devdock/internal/guard"
	"devdock/internal/jumpserver"
	"devdock/internal/storage"
	"devdock/internal/tunnel"
)

type Server struct {
	cfg          config.Config
	store        *storage.Store
	tunnels      *tunnel.Pool
	sqlMgr       *sqldriver.Manager
	redis        *redisdriver.Manager
	sshMgr       *sshdriver.Manager
	esMgr        *esdriver.Manager
	kafkaMgr     *kafkadriver.Manager
	rabbitMgr    *rabbitmqdriver.Manager
	aiSvc        *ai.Service
	uiFS         fs.FS
	jmsMu           sync.Mutex
	jmsClient       *jumpserver.Client
	jmsClientSig    string
	jmsRefreshMu    sync.Mutex
	jmsRefreshLocks map[string]*sync.Mutex
	diaryLock       diaryLockSession
	onShutdown      func()
}

func (s *Server) SetShutdownFunc(fn func()) {
	s.onShutdown = fn
}

func NewServer(cfg config.Config, store *storage.Store, tunnels *tunnel.Pool, sqlMgr *sqldriver.Manager, redisMgr *redisdriver.Manager, sshMgr *sshdriver.Manager, esMgr *esdriver.Manager, kafkaMgr *kafkadriver.Manager, rabbitMgr *rabbitmqdriver.Manager, aiSvc *ai.Service, uiFS fs.FS) *Server {
	return &Server{
		cfg:       cfg,
		store:     store,
		tunnels:   tunnels,
		sqlMgr:    sqlMgr,
		redis:     redisMgr,
		sshMgr:    sshMgr,
		esMgr:     esMgr,
		kafkaMgr:  kafkaMgr,
		rabbitMgr: rabbitMgr,
		aiSvc:     aiSvc,
		uiFS:      uiFS,
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Auth handshake for non-dev mode: exchanges one-time URL token for HttpOnly cookie.
	mux.HandleFunc("GET /auth", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("token") == s.cfg.SessionToken {
			http.SetCookie(w, &http.Cookie{
				Name:     "devdock_token",
				Value:    s.cfg.SessionToken,
				Path:     "/",
				HttpOnly: true,
				SameSite: http.SameSiteStrictMode,
			})
			http.Redirect(w, r, "/", http.StatusFound)
			return
		}
		http.Error(w, "invalid session token", http.StatusUnauthorized)
	})

	apiMux := http.NewServeMux()
	apiMux.HandleFunc("GET /api/v1/health", s.handleHealth)
	apiMux.HandleFunc("GET /api/v1/bootstrap", s.handleBootstrap)
	apiMux.HandleFunc("GET /api/v1/update/check", s.handleCheckUpdate)
	apiMux.HandleFunc("POST /api/v1/update/apply", s.handleApplyUpdate)
	apiMux.HandleFunc("GET /api/v1/update/status", s.handleUpdateStatus)
	apiMux.HandleFunc("GET /api/v1/system/shortcuts", s.handleGetShortcuts)
	apiMux.HandleFunc("POST /api/v1/system/shortcuts", s.handleCreateShortcuts)
	apiMux.HandleFunc("DELETE /api/v1/system/shortcuts", s.handleDeleteShortcuts)
	apiMux.HandleFunc("GET /api/v1/settings/ui", s.handleGetUISettings)
	apiMux.HandleFunc("PUT /api/v1/settings/ui", s.handleSaveUISettings)
	apiMux.HandleFunc("GET /api/v1/system/storage", s.handleGetStorageStats)
	apiMux.HandleFunc("POST /api/v1/system/storage/cleanup", s.handleCleanupStorage)

	// Projects & Environments
	apiMux.HandleFunc("POST /api/v1/projects", s.handleCreateProject)
	apiMux.HandleFunc("POST /api/v1/environments", s.handleCreateEnv)
	apiMux.HandleFunc("PUT /api/v1/environments/{id}", s.handleUpdateEnv)
	apiMux.HandleFunc("PUT /api/v1/environments/{id}/variables", s.handleUpdateEnvVariables)
	apiMux.HandleFunc("DELETE /api/v1/environments/{id}", s.handleDeleteEnv)
	apiMux.HandleFunc("PATCH /api/v1/environments/{id}/readonly", s.handleToggleEnvReadOnly)

	// SSH Tunnels
	apiMux.HandleFunc("GET /api/v1/tunnels", s.handleListTunnels)
	apiMux.HandleFunc("POST /api/v1/tunnels", s.handleCreateTunnel)
	apiMux.HandleFunc("PUT /api/v1/tunnels/{id}", s.handleUpdateTunnel)
	apiMux.HandleFunc("DELETE /api/v1/tunnels/{id}", s.handleDeleteTunnel)
	apiMux.HandleFunc("POST /api/v1/tunnels/test", s.handleTestTunnel)
	apiMux.HandleFunc("GET /api/v1/tunnels/status", s.handleTunnelStatus)

	// Connections
	apiMux.HandleFunc("GET /api/v1/connections", s.handleListConnections)
	apiMux.HandleFunc("POST /api/v1/connections", s.handleCreateConnection)
	apiMux.HandleFunc("PUT /api/v1/connections/{id}", s.handleUpdateConnection)
	apiMux.HandleFunc("DELETE /api/v1/connections/{id}", s.handleDeleteConnection)
	apiMux.HandleFunc("POST /api/v1/connections/{id}/test", s.handleTestSavedConnection)
	apiMux.HandleFunc("POST /api/v1/connections/test", s.handleTestRawConnection)
	apiMux.HandleFunc("POST /api/v1/connections/parse", s.handleParseConnectionText)

	// JumpServer integration
	apiMux.HandleFunc("GET /api/v1/integrations/jumpserver", s.handleJumpServerGetConfig)
	apiMux.HandleFunc("PUT /api/v1/integrations/jumpserver", s.handleJumpServerSaveConfig)
	apiMux.HandleFunc("POST /api/v1/integrations/jumpserver/test", s.handleJumpServerTest)
	apiMux.HandleFunc("GET /api/v1/integrations/jumpserver/assets", s.handleJumpServerListAssets)
	apiMux.HandleFunc("POST /api/v1/integrations/jumpserver/import", s.handleJumpServerImport)
	apiMux.HandleFunc("POST /api/v1/integrations/jumpserver/connections/{id}/refresh", s.handleJumpServerRefreshConnection)

	// DBX import integration
	apiMux.HandleFunc("POST /api/v1/integrations/dbx/preview", s.handleDBXPreview)
	apiMux.HandleFunc("POST /api/v1/integrations/dbx/import", s.handleDBXImport)

	// SQL Driver endpoints
	apiMux.HandleFunc("GET /api/v1/sql/{id}/databases", s.handleSQLDatabases)
	apiMux.HandleFunc("GET /api/v1/sql/{id}/tables", s.handleSQLTables)
	apiMux.HandleFunc("GET /api/v1/sql/{id}/columns", s.handleSQLColumns)
	apiMux.HandleFunc("GET /api/v1/sql/{id}/routines", s.handleSQLRoutines)
	apiMux.HandleFunc("GET /api/v1/sql/{id}/schema", s.handleSQLSchema)
	apiMux.HandleFunc("POST /api/v1/sql/{id}/execute", s.handleSQLExecute)
	apiMux.HandleFunc("POST /api/v1/sql/{id}/export", s.handleSQLExportCSV)
	apiMux.HandleFunc("POST /api/v1/sql/{id}/export/stream", s.handleSQLExportCSVStream)
	apiMux.HandleFunc("GET /api/v1/sql/{id}/workspace", s.handleGetSQLWorkspace)
	apiMux.HandleFunc("PUT /api/v1/sql/{id}/workspace", s.handleSaveSQLWorkspace)
	apiMux.HandleFunc("POST /api/v1/export/csv", s.handlePrepareCSVExport)
	apiMux.HandleFunc("POST /api/v1/export/text", s.handlePrepareTextExport)
	apiMux.HandleFunc("GET /api/v1/export/download/{id}", s.handleDownloadExport)

	// Redis Driver endpoints
	apiMux.HandleFunc("GET /api/v1/redis/{id}/info", s.handleRedisInfo)
	apiMux.HandleFunc("GET /api/v1/redis/{id}/keys", s.handleRedisScanKeys)
	apiMux.HandleFunc("GET /api/v1/redis/{id}/key", s.handleRedisGetKey)
	apiMux.HandleFunc("POST /api/v1/redis/{id}/key", s.handleRedisSetKey)
	apiMux.HandleFunc("DELETE /api/v1/redis/{id}/key", s.handleRedisDeleteKey)
	apiMux.HandleFunc("POST /api/v1/redis/{id}/ttl", s.handleRedisUpdateTTL)
	apiMux.HandleFunc("POST /api/v1/redis/{id}/command", s.handleRedisCommand)

	// Elasticsearch & OpenSearch Driver endpoints
	apiMux.HandleFunc("GET /api/v1/es/{id}/cluster", s.handleESCluster)
	apiMux.HandleFunc("GET /api/v1/es/{id}/mapping", s.handleESMapping)
	apiMux.HandleFunc("POST /api/v1/es/{id}/execute", s.handleESExecute)

	// Kafka & RabbitMQ Message Queue Driver endpoints
	apiMux.HandleFunc("GET /api/v1/kafka/{id}/overview", s.handleKafkaOverview)
	apiMux.HandleFunc("GET /api/v1/kafka/{id}/topic", s.handleKafkaTopicDetail)
	apiMux.HandleFunc("GET /api/v1/kafka/{id}/group", s.handleKafkaGroupDetail)
	apiMux.HandleFunc("POST /api/v1/kafka/{id}/peek", s.handleKafkaPeek)
	apiMux.HandleFunc("POST /api/v1/kafka/{id}/produce", s.handleKafkaProduce)
	apiMux.HandleFunc("POST /api/v1/kafka/{id}/topics", s.handleKafkaCreateTopic)
	apiMux.HandleFunc("DELETE /api/v1/kafka/{id}/topics", s.handleKafkaDeleteTopic)

	apiMux.HandleFunc("GET /api/v1/rabbitmq/{id}/overview", s.handleRabbitMQOverview)
	apiMux.HandleFunc("POST /api/v1/rabbitmq/{id}/peek", s.handleRabbitMQPeek)
	apiMux.HandleFunc("POST /api/v1/rabbitmq/{id}/publish", s.handleRabbitMQPublish)
	apiMux.HandleFunc("POST /api/v1/rabbitmq/{id}/purge", s.handleRabbitMQPurge)

	// SSH Terminal (WebSocket PTY) & SFTP File Manager endpoints
	apiMux.HandleFunc("GET /api/v1/ssh/{id}/terminal", s.handleSSHTerminal)
	apiMux.HandleFunc("GET /api/v1/ssh/{id}/sftp/list", s.handleSFTPList)
	apiMux.HandleFunc("GET /api/v1/ssh/{id}/sftp/file", s.handleSFTPReadFile)
	apiMux.HandleFunc("PUT /api/v1/ssh/{id}/sftp/file", s.handleSFTPWriteFile)
	apiMux.HandleFunc("POST /api/v1/ssh/{id}/sftp/mkdir", s.handleSFTPMkdir)
	apiMux.HandleFunc("POST /api/v1/ssh/{id}/sftp/rename", s.handleSFTPRename)
	apiMux.HandleFunc("DELETE /api/v1/ssh/{id}/sftp/entry", s.handleSFTPDelete)
	apiMux.HandleFunc("POST /api/v1/ssh/{id}/sftp/upload", s.handleSFTPUpload)
	apiMux.HandleFunc("GET /api/v1/ssh/{id}/sftp/download", s.handleSFTPDownload)

	// Saved queries & Audit
	apiMux.HandleFunc("GET /api/v1/queries", s.handleListQueries)
	apiMux.HandleFunc("POST /api/v1/queries", s.handleSaveQuery)
	apiMux.HandleFunc("PUT /api/v1/queries/{id}", s.handleUpdateQuery)
	apiMux.HandleFunc("DELETE /api/v1/queries/{id}", s.handleDeleteQuery)
	apiMux.HandleFunc("GET /api/v1/audit", s.handleListAudit)

	// AI CLI Assistant endpoints
	apiMux.HandleFunc("GET /api/v1/ai/providers", s.handleAIProviders)
	apiMux.HandleFunc("POST /api/v1/ai/prewarm", s.handleAIPrewarm)
	apiMux.HandleFunc("POST /api/v1/ai/stream", s.handleAIStream)
	apiMux.HandleFunc("GET /api/v1/ai/memory/{id}", s.handleAIMemoryGet)
	apiMux.HandleFunc("POST /api/v1/ai/memory/{id}/sync", s.handleAIMemorySync)
	apiMux.HandleFunc("PUT /api/v1/ai/memory/{id}/notes", s.handleAIMemoryUpdateNotes)
	apiMux.HandleFunc("DELETE /api/v1/ai/memory/{id}", s.handleAIMemoryDelete)
	apiMux.HandleFunc("GET /api/v1/ai/kb/{id}", s.handleAIKBList)
	apiMux.HandleFunc("POST /api/v1/ai/kb/{id}/rebuild", s.handleAIKBRebuild)
	apiMux.HandleFunc("POST /api/v1/ai/kb/{id}", s.handleAIKBCreate)
	apiMux.HandleFunc("POST /api/v1/ai/kb/{id}/import", s.handleAIKBImport)
	apiMux.HandleFunc("PUT /api/v1/ai/kb/{id}/{entryId}", s.handleAIKBUpdate)
	apiMux.HandleFunc("DELETE /api/v1/ai/kb/{id}/{entryId}", s.handleAIKBDelete)
	apiMux.HandleFunc("DELETE /api/v1/ai/kb/{id}", s.handleAIKBClear)

	// HTTP / API Debugger (CORS-free proxy + saved requests + history)
	apiMux.HandleFunc("POST /api/v1/http/execute", s.handleHTTPExecute)
	apiMux.HandleFunc("GET /api/v1/http/requests", s.handleListHTTPRequests)
	apiMux.HandleFunc("POST /api/v1/http/requests", s.handleCreateHTTPRequest)
	apiMux.HandleFunc("PUT /api/v1/http/requests/{id}", s.handleUpdateHTTPRequest)
	apiMux.HandleFunc("DELETE /api/v1/http/requests/{id}", s.handleDeleteHTTPRequest)
	apiMux.HandleFunc("GET /api/v1/http/history", s.handleListHTTPHistory)
	apiMux.HandleFunc("DELETE /api/v1/http/history", s.handleClearHTTPHistory)

	// Local File Explorer endpoints (for Text Editor workspace)
	apiMux.HandleFunc("GET /api/v1/fs/home", s.handleFSHome)
	apiMux.HandleFunc("POST /api/v1/fs/pick-folder", s.handleFSPickFolder)
	apiMux.HandleFunc("GET /api/v1/fs/list", s.handleFSList)
	apiMux.HandleFunc("GET /api/v1/fs/file", s.handleFSReadFile)
	apiMux.HandleFunc("GET /api/v1/fs/raw", s.handleFSRawFile)
	apiMux.HandleFunc("PUT /api/v1/fs/file", s.handleFSWriteFile)
	apiMux.HandleFunc("POST /api/v1/fs/create", s.handleFSCreate)
	apiMux.HandleFunc("POST /api/v1/fs/rename", s.handleFSRename)
	apiMux.HandleFunc("DELETE /api/v1/fs/entry", s.handleFSDelete)
	apiMux.HandleFunc("POST /api/v1/fs/reveal", s.handleFSReveal)
	apiMux.HandleFunc("POST /api/v1/fs/open", s.handleFSOpen)

	// Diary & Daily Journal endpoints
	apiMux.HandleFunc("GET /api/v1/diary/entries", s.handleDiaryListEntries)
	apiMux.HandleFunc("GET /api/v1/diary/entries/{scopeType}/{scopeKey}", s.handleDiaryGetEntry)
	apiMux.HandleFunc("PUT /api/v1/diary/entries/{scopeType}/{scopeKey}", s.handleDiaryUpsertEntry)
	apiMux.HandleFunc("DELETE /api/v1/diary/entries/{id}", s.handleDiaryDeleteEntry)
	apiMux.HandleFunc("GET /api/v1/diary/calendar", s.handleDiaryCalendar)
	apiMux.HandleFunc("GET /api/v1/diary/stats", s.handleDiaryStats)
	apiMux.HandleFunc("GET /api/v1/diary/tags", s.handleDiaryTags)
	apiMux.HandleFunc("GET /api/v1/diary/moments", s.handleDiaryListMoments)
	apiMux.HandleFunc("POST /api/v1/diary/moments", s.handleDiaryCreateMoment)
	apiMux.HandleFunc("PUT /api/v1/diary/moments/{id}", s.handleDiaryUpdateMoment)
	apiMux.HandleFunc("DELETE /api/v1/diary/moments/{id}", s.handleDiaryDeleteMoment)
	apiMux.HandleFunc("GET /api/v1/diary/templates", s.handleDiaryListTemplates)
	apiMux.HandleFunc("POST /api/v1/diary/templates", s.handleDiarySaveTemplate)
	apiMux.HandleFunc("DELETE /api/v1/diary/templates/{id}", s.handleDiaryDeleteTemplate)
	apiMux.HandleFunc("GET /api/v1/diary/work-context", s.handleDiaryWorkContext)
	apiMux.HandleFunc("GET /api/v1/diary/weekly-source", s.handleDiaryWeeklySource)
	apiMux.HandleFunc("POST /api/v1/diary/ai-summarize", s.handleDiaryAISummarize)
	apiMux.HandleFunc("GET /api/v1/diary/lock/status", s.handleDiaryLockStatus)
	apiMux.HandleFunc("POST /api/v1/diary/lock/setup", s.handleDiaryLockSetup)
	apiMux.HandleFunc("POST /api/v1/diary/lock/unlock", s.handleDiaryLockUnlock)
	apiMux.HandleFunc("POST /api/v1/diary/lock/lock", s.handleDiaryLockLock)
	apiMux.HandleFunc("GET /api/v1/diary/settings", s.handleDiaryGetSettings)
	apiMux.HandleFunc("PUT /api/v1/diary/settings", s.handleDiarySaveSettings)
	apiMux.HandleFunc("POST /api/v1/diary/mirror/sync", s.handleDiarySyncMirror)
	apiMux.HandleFunc("POST /api/v1/diary/export", s.handleDiaryExportZIP)
	apiMux.HandleFunc("POST /api/v1/diary/assets", s.handleDiaryUploadAsset)
	apiMux.HandleFunc("GET /api/v1/diary/assets/{ym}/{filename}", s.handleDiaryGetAsset)

	mux.Handle("/api/", s.securityMiddleware(apiMux))

	if s.uiFS != nil {
		fileServer := http.FileServer(http.FS(s.uiFS))
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			path := strings.TrimPrefix(r.URL.Path, "/")
			if path == "" {
				path = "index.html"
			}
			if _, err := fs.Stat(s.uiFS, path); err != nil {
				r2 := r.Clone(r.Context())
				r2.URL.Path = "/"
				fileServer.ServeHTTP(w, r2)
				return
			}
			fileServer.ServeHTTP(w, r)
		})
	}

	return mux
}

func (s *Server) securityMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" {
			if !isLocalOrigin(origin) {
				writeError(w, http.StatusForbidden, "origin not allowed")
				return
			}
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-DevDock-Token")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		// In production single-binary mode, require session token via header or HttpOnly cookie.
		if !s.cfg.DevMode && s.cfg.SessionToken != "" && r.URL.Path != "/api/v1/health" {
			headerTok := r.Header.Get("X-DevDock-Token")
			cookieTok := ""
			if c, err := r.Cookie("devdock_token"); err == nil {
				cookieTok = c.Value
			}
			if headerTok != s.cfg.SessionToken && cookieTok != s.cfg.SessionToken {
				writeError(w, http.StatusUnauthorized, "unauthorized: missing session token")
				return
			}
		}

		next.ServeHTTP(w, r)
	})
}

func isLocalOrigin(origin string) bool {
	return strings.HasPrefix(origin, "http://127.0.0.1:") ||
		strings.HasPrefix(origin, "http://localhost:") ||
		origin == "http://127.0.0.1" ||
		origin == "http://localhost"
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{"error": msg})
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"version": config.AppVersion,
		"time":    time.Now().UTC(),
	})
}

func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	projects, err := s.store.ListProjects()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	envs, err := s.store.ListEnvironments("")
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	conns, err := s.store.ListConnections("")
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	tunnels, err := s.store.ListTunnels()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"version":        config.AppVersion,
		"data_dir":       s.store.DataDir(),
		"projects":       projects,
		"environments":   envs,
		"connections":    conns,
		"tunnels":        tunnels,
		"active_tunnels": s.tunnels.Status(),
	})
}

func (s *Server) handleCreateProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Name) == "" {
		writeError(w, http.StatusBadRequest, "project name is required")
		return
	}
	p, err := s.store.CreateProject(strings.TrimSpace(body.Name), strings.TrimSpace(body.Description))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, p)
}

func (s *Server) handleCreateEnv(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProjectID       string            `json:"project_id"`
		Name            string            `json:"name"`
		Level           string            `json:"level"`
		Color           string            `json:"color"`
		ReadOnlyDefault bool              `json:"read_only_default"`
		Variables       map[string]string `json:"variables,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ProjectID == "" || body.Name == "" {
		writeError(w, http.StatusBadRequest, "project_id and name are required")
		return
	}
	if body.Level == "" {
		body.Level = "dev"
	}
	if body.Color == "" {
		body.Color = "#10b981"
	}
	e, err := s.store.CreateEnvironment(body.ProjectID, body.Name, body.Level, body.Color, body.ReadOnlyDefault)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if len(body.Variables) > 0 {
		if updated, uErr := s.store.UpdateEnvironmentVariables(e.ID, body.Variables); uErr == nil {
			e = updated
		}
	}
	writeJSON(w, http.StatusCreated, e)
}

func (s *Server) handleUpdateEnv(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Name            string             `json:"name"`
		Level           string             `json:"level"`
		Color           string             `json:"color"`
		ReadOnlyDefault bool               `json:"read_only_default"`
		Variables       *map[string]string `json:"variables,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Name) == "" {
		writeError(w, http.StatusBadRequest, "name is required")
		return
	}
	if body.Level == "" {
		body.Level = "dev"
	}
	if body.Color == "" {
		body.Color = "#10b981"
	}
	e, err := s.store.UpdateEnvironment(id, strings.TrimSpace(body.Name), body.Level, body.Color, body.ReadOnlyDefault)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if body.Variables != nil {
		e, err = s.store.UpdateEnvironmentVariables(id, *body.Variables)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	writeJSON(w, http.StatusOK, e)
}

func (s *Server) handleUpdateEnvVariables(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Variables map[string]string `json:"variables"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	e, err := s.store.UpdateEnvironmentVariables(id, body.Variables)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, e)
}

func (s *Server) handleDeleteEnv(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	cnt, err := s.store.CountEnvironments()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if cnt <= 1 {
		writeError(w, http.StatusBadRequest, "至少需要保留一个分组")
		return
	}
	if conns, err := s.store.ListConnections(id); err == nil {
		for _, c := range conns {
			s.sqlMgr.Evict(c.ID)
			s.redis.Evict(c.ID)
			s.sshMgr.Evict(c.ID)
			s.esMgr.Evict(c.ID)
			s.kafkaMgr.Evict(c.ID)
			s.rabbitMgr.Evict(c.ID)
		}
	}
	if err := s.store.DeleteEnvironment(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleToggleEnvReadOnly(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		ReadOnly bool `json:"read_only"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	if err := s.store.UpdateEnvironmentReadOnly(id, body.ReadOnly); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "read_only": body.ReadOnly})
}

// --- Tunnels ---

func (s *Server) handleListTunnels(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListTunnels()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleCreateTunnel(w http.ResponseWriter, r *http.Request) {
	var in storage.SSHTunnelInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Name == "" || in.Host == "" || in.Username == "" {
		writeError(w, http.StatusBadRequest, "name, host, username are required")
		return
	}
	t, err := s.store.CreateTunnel(in)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, t)
}

func (s *Server) handleUpdateTunnel(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in storage.SSHTunnelInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	t, err := s.store.UpdateTunnel(id, in)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.tunnels.Evict(id)
	s.sshMgr.Evict(id)
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleDeleteTunnel(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.tunnels.Evict(id)
	s.sshMgr.Evict(id)
	if err := s.store.DeleteTunnel(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTestTunnel(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ID string `json:"id"`
		storage.SSHTunnelInput
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	var (
		t   storage.SSHTunnel
		sec storage.SSHTunnelSecret
		err error
	)
	if in.ID != "" {
		t, sec, err = s.store.GetTunnelWithSecret(in.ID)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
	} else {
		port := in.Port
		if port <= 0 {
			port = 22
		}
		t = storage.SSHTunnel{
			Name:         in.Name,
			Host:         in.Host,
			Port:         port,
			Username:     in.Username,
			AuthType:     in.AuthType,
			JumpTunnelID: in.JumpTunnelID,
		}
		sec = storage.SSHTunnelSecret{
			Password:   in.Password,
			PrivateKey: in.PrivateKey,
			Passphrase: in.Passphrase,
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	lat, ver, err := s.tunnels.Test(ctx, t, sec)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "message": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "latency_ms": lat, "version": ver})
}

func (s *Server) handleTunnelStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.tunnels.Status())
}

// --- Connections ---

func (s *Server) handleListConnections(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListConnections(r.URL.Query().Get("env_id"))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleCreateConnection(w http.ResponseWriter, r *http.Request) {
	var in storage.ConnectionInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Name == "" || in.Type == "" || in.EnvID == "" {
		writeError(w, http.StatusBadRequest, "env_id, type and name are required")
		return
	}
	if in.Type != "mysql" && in.Type != "redis" && in.Type != "ssh" && in.Type != "es" && in.Type != "kafka" && in.Type != "rabbitmq" {
		writeError(w, http.StatusBadRequest, "only mysql, redis, ssh, es, kafka and rabbitmq connections are supported")
		return
	}
	if in.Password == "" && in.Token == "" && in.PrivateKey == "" && in.Passphrase == "" && in.SourceConnectionID != "" {
		if _, srcSec, err := s.store.GetConnectionWithSecret(in.SourceConnectionID); err == nil {
			in.Password = srcSec.Password
			in.Token = srcSec.Token
			in.PrivateKey = srcSec.PrivateKey
			in.Passphrase = srcSec.Passphrase
		}
	}
	c, err := s.store.CreateConnection(in)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, c)
}

func (s *Server) handleUpdateConnection(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in storage.ConnectionInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	if in.Type != "" && in.Type != "mysql" && in.Type != "redis" && in.Type != "ssh" && in.Type != "es" && in.Type != "kafka" && in.Type != "rabbitmq" {
		writeError(w, http.StatusBadRequest, "only mysql, redis, ssh, es, kafka and rabbitmq connections are supported")
		return
	}
	c, err := s.store.UpdateConnection(id, in)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.sqlMgr.Evict(id)
	s.redis.Evict(id)
	s.sshMgr.Evict(id)
	s.esMgr.Evict(id)
	s.kafkaMgr.Evict(id)
	s.rabbitMgr.Evict(id)
	writeJSON(w, http.StatusOK, c)
}

func (s *Server) handleDeleteConnection(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.sqlMgr.Evict(id)
	s.redis.Evict(id)
	s.sshMgr.Evict(id)
	s.esMgr.Evict(id)
	s.kafkaMgr.Evict(id)
	s.rabbitMgr.Evict(id)
	if err := s.store.DeleteConnection(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTestSavedConnection(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	conn, sec, err := s.store.GetConnectionWithSecret(id)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	s.runConnectionTest(w, r.Context(), conn, sec)
}

func (s *Server) handleTestRawConnection(w http.ResponseWriter, r *http.Request) {
	var in storage.ConnectionInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	conn := storage.Connection{
		Type:     in.Type,
		Name:     in.Name,
		TunnelID: in.TunnelID,
		Config:   in.Config,
	}
	sec := storage.ConnectionSecret{
		Password:   in.Password,
		Token:      in.Token,
		PrivateKey: in.PrivateKey,
		Passphrase: in.Passphrase,
	}
	if sec.Password == "" && sec.Token == "" && sec.PrivateKey == "" && sec.Passphrase == "" && in.SourceConnectionID != "" {
		if _, srcSec, err := s.store.GetConnectionWithSecret(in.SourceConnectionID); err == nil {
			sec = srcSec
		}
	}
	s.runConnectionTest(w, r.Context(), conn, sec)
}

func (s *Server) execDriverTest(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) (any, bool, string) {
	tctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	switch conn.Type {
	case "mysql":
		res := s.sqlMgr.Test(tctx, conn, sec)
		return res, res.OK, res.Message
	case "redis":
		res := s.redis.Test(tctx, conn, sec)
		return res, res.OK, res.Message
	case "ssh":
		res := s.sshMgr.Test(tctx, conn, sec)
		return res, res.OK, res.Message
	case "es":
		res := s.esMgr.Test(tctx, conn, sec)
		return res, res.OK, res.Message
	case "kafka":
		res := s.kafkaMgr.Test(tctx, conn, sec)
		return res, res.OK, res.Message
	case "rabbitmq":
		res := s.rabbitMgr.Test(tctx, conn, sec)
		return res, res.OK, res.Message
	default:
		msg := "当前仅支持 MySQL、Redis、SSH、ES/OpenSearch、Kafka 与 RabbitMQ 连接，不支持类型：" + conn.Type
		return map[string]any{"ok": false, "message": msg}, false, msg
	}
}

func (s *Server) runConnectionTest(w http.ResponseWriter, ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) {
	payload, ok, msg := s.execDriverTest(ctx, conn, sec)
	if !ok && conn.ID != "" && conn.Config.JumpServerAssetID != "" && isJumpServerAuthMessage(msg) {
		upConn, upSec, renewed, written := s.tryRenewJumpServerOnError(w, ctx, conn, sec, errors.New(msg))
		if written {
			return
		}
		if renewed {
			payload, _, _ = s.execDriverTest(ctx, upConn, upSec)
		}
	}
	writeJSON(w, http.StatusOK, payload)
}

func callWithJumpServerRenew[T any](
	s *Server,
	w http.ResponseWriter,
	ctx context.Context,
	conn storage.Connection,
	sec storage.ConnectionSecret,
	fn func(storage.Connection, storage.ConnectionSecret) (T, error),
) (T, bool, error) {
	res, err := fn(conn, sec)
	if err == nil {
		return res, false, nil
	}
	upConn, upSec, renewed, written := s.tryRenewJumpServerOnError(w, ctx, conn, sec, err)
	if written {
		var zero T
		return zero, true, nil
	}
	if renewed {
		res, err = fn(upConn, upSec)
		return res, false, err
	}
	var zero T
	return zero, false, err
}

// --- SQL Endpoints ---

func (s *Server) handleSQLDatabases(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	dbs, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) ([]string, error) {
		return s.sqlMgr.ListDatabases(r.Context(), c, sc)
	})
	if written {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"databases": dbs})
}

func (s *Server) handleSQLTables(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	db := r.URL.Query().Get("database")
	tables, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) ([]sqldriver.TableInfo, error) {
		return s.sqlMgr.ListTables(r.Context(), c, sc, db)
	})
	if written {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tables": tables})
}

func (s *Server) handleSQLColumns(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	db := r.URL.Query().Get("database")
	columns, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) (map[string][]sqldriver.ColumnInfo, error) {
		return s.sqlMgr.ListColumns(r.Context(), c, sc, db)
	})
	if written {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"columns": columns})
}

func (s *Server) handleSQLRoutines(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	db := r.URL.Query().Get("database")
	routines, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) ([]sqldriver.RoutineInfo, error) {
		return s.sqlMgr.ListRoutines(r.Context(), c, sc, db)
	})
	if written {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"routines": routines})
}

func (s *Server) handleSQLSchema(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	db := r.URL.Query().Get("database")
	table := r.URL.Query().Get("table")
	if table == "" {
		writeError(w, http.StatusBadRequest, "table parameter is required")
		return
	}
	schema, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) (sqldriver.TableSchema, error) {
		return s.sqlMgr.GetTableSchema(r.Context(), c, sc, db, table)
	})
	if written {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, schema)
}

func (s *Server) handleSQLExecute(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	conn, sec, err := s.store.GetConnectionWithSecret(connID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	env, _ := s.store.GetEnvironment(conn.EnvID)

	var body struct {
		Database  string `json:"database"`
		SQL       string `json:"sql"`
		Confirmed bool   `json:"confirmed"`
		Limit     int    `json:"limit"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	readOnly := env.ReadOnlyDefault || conn.Config.ReadOnly
	stmts := sqldriver.SplitSQLStatements(body.SQL)
	if len(stmts) == 0 {
		stmts = []string{body.SQL}
	}
	decision := guard.Decision{Action: guard.ActionAllow, Risk: "safe", ReadOnly: true}
	for _, stmt := range stmts {
		d := guard.CheckSQL(env.Level, readOnly, stmt)
		if d.Action == guard.ActionBlock {
			decision = d
			break
		}
		if d.Action == guard.ActionRequireConfirm {
			if decision.Action != guard.ActionRequireConfirm || d.Risk == "dangerous" {
				decision = d
			}
		}
	}
	if len(stmts) > 1 && decision.Action == guard.ActionRequireConfirm {
		decision.Reason = "批量 SQL（共 " + strconv.Itoa(len(stmts)) + " 条语句）：" + decision.Reason
	}
	decision = guard.RefineReadOnlyDecision(decision, env.ReadOnlyDefault, conn.Config.ReadOnly, conn.Name)
	if decision.Action == guard.ActionBlock {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "sql",
			Action:       "execute",
			Summary:      truncate(body.SQL, 160),
			Status:       "blocked",
		})
		writeJSON(w, http.StatusForbidden, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}
	if decision.Action == guard.ActionRequireConfirm && !body.Confirmed {
		writeJSON(w, http.StatusConflict, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}

	res, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) (sqldriver.ExecResult, error) {
		return s.sqlMgr.Execute(r.Context(), c, sc, body.Database, body.SQL, body.Limit)
	})
	if written {
		return
	}
	if err != nil {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "sql",
			Action:       "execute",
			Summary:      truncate(body.SQL, 160),
			Status:       "error",
		})
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	s.store.AppendAudit(storage.AuditLog{
		EnvID:        conn.EnvID,
		ConnectionID: conn.ID,
		Module:       "sql",
		Action:       "execute",
		Summary:      truncate(body.SQL, 160),
		Status:       "ok",
		DurationMs:   res.DurationMs,
	})
	writeJSON(w, http.StatusOK, res)
}

// --- Redis Endpoints ---

func (s *Server) handleRedisInfo(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	db, _ := strconv.Atoi(r.URL.Query().Get("db"))
	info, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) (redisdriver.InfoSummary, error) {
		return s.redis.Info(r.Context(), c, sc, db)
	})
	if written {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Server) handleRedisScanKeys(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	db, _ := strconv.Atoi(r.URL.Query().Get("db"))
	pattern := r.URL.Query().Get("pattern")
	cursor, _ := strconv.ParseUint(r.URL.Query().Get("cursor"), 10, 64)
	count, _ := strconv.ParseInt(r.URL.Query().Get("count"), 10, 64)

	res, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) (redisdriver.ScanResult, error) {
		return s.redis.ScanKeys(r.Context(), c, sc, db, pattern, cursor, count)
	})
	if written {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleRedisGetKey(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	db, _ := strconv.Atoi(r.URL.Query().Get("db"))
	key := r.URL.Query().Get("key")
	detail, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) (redisdriver.KeyDetail, error) {
		return s.redis.GetKey(r.Context(), c, sc, db, key)
	})
	if written {
		return
	}
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleRedisSetKey(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	env, _ := s.store.GetEnvironment(conn.EnvID)

	var body struct {
		DB        int  `json:"db"`
		Confirmed bool `json:"confirmed"`
		redisdriver.SetKeyInput
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}

	readOnly := env.ReadOnlyDefault || conn.Config.ReadOnly
	decision := guard.RefineReadOnlyDecision(guard.CheckRedis(env.Level, readOnly, "SET"), env.ReadOnlyDefault, conn.Config.ReadOnly, conn.Name)
	if decision.Action == guard.ActionBlock {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}
	if decision.Action == guard.ActionRequireConfirm && !body.Confirmed {
		writeJSON(w, http.StatusConflict, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}

	if err := s.redis.SetKey(r.Context(), conn, sec, body.DB, body.SetKeyInput); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        conn.EnvID,
		ConnectionID: conn.ID,
		Module:       "redis",
		Action:       "set",
		Summary:      body.Type + " " + body.Key,
		Status:       "ok",
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRedisDeleteKey(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	env, _ := s.store.GetEnvironment(conn.EnvID)
	db, _ := strconv.Atoi(r.URL.Query().Get("db"))
	key := r.URL.Query().Get("key")
	confirmed := r.URL.Query().Get("confirmed") == "true"

	readOnly := env.ReadOnlyDefault || conn.Config.ReadOnly
	decision := guard.RefineReadOnlyDecision(guard.CheckRedis(env.Level, readOnly, "DEL"), env.ReadOnlyDefault, conn.Config.ReadOnly, conn.Name)
	if decision.Action == guard.ActionBlock {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}
	if decision.Action == guard.ActionRequireConfirm && !confirmed {
		writeJSON(w, http.StatusConflict, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}

	if err := s.redis.DeleteKey(r.Context(), conn, sec, db, key); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRedisUpdateTTL(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	env, _ := s.store.GetEnvironment(conn.EnvID)

	var body struct {
		DB        int    `json:"db"`
		Key       string `json:"key"`
		TTL       int64  `json:"ttl"`
		Confirmed bool   `json:"confirmed"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	readOnly := env.ReadOnlyDefault || conn.Config.ReadOnly
	decision := guard.RefineReadOnlyDecision(guard.CheckRedis(env.Level, readOnly, "EXPIRE"), env.ReadOnlyDefault, conn.Config.ReadOnly, conn.Name)
	if decision.Action == guard.ActionBlock {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}
	if decision.Action == guard.ActionRequireConfirm && !body.Confirmed {
		writeJSON(w, http.StatusConflict, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}

	if err := s.redis.UpdateTTL(r.Context(), conn, sec, body.DB, body.Key, body.TTL); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRedisCommand(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	env, _ := s.store.GetEnvironment(conn.EnvID)

	var body struct {
		DB        int    `json:"db"`
		Command   string `json:"command"`
		Confirmed bool   `json:"confirmed"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}

	args := redisdriver.ParseCommand(body.Command)
	if len(args) == 0 {
		writeError(w, http.StatusBadRequest, "empty command")
		return
	}
	readOnly := env.ReadOnlyDefault || conn.Config.ReadOnly
	decision := guard.RefineReadOnlyDecision(guard.CheckRedis(env.Level, readOnly, args[0]), env.ReadOnlyDefault, conn.Config.ReadOnly, conn.Name)
	if decision.Action == guard.ActionBlock {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "redis",
			Action:       strings.ToUpper(args[0]),
			Summary:      truncate(body.Command, 160),
			Status:       "blocked",
		})
		writeJSON(w, http.StatusForbidden, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}
	if decision.Action == guard.ActionRequireConfirm && !body.Confirmed {
		writeJSON(w, http.StatusConflict, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}

	type cmdOut struct {
		out string
		dur int64
	}
	res, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) (cmdOut, error) {
		o, d, e := s.redis.ExecCommand(r.Context(), c, sc, body.DB, args)
		return cmdOut{out: o, dur: d}, e
	})
	if written {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	out, dur := res.out, res.dur
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        conn.EnvID,
		ConnectionID: conn.ID,
		Module:       "redis",
		Action:       strings.ToUpper(args[0]),
		Summary:      truncate(body.Command, 160),
		Status:       "ok",
		DurationMs:   dur,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"output":      out,
		"duration_ms": dur,
	})
}

// --- Elasticsearch & OpenSearch Endpoints ---

func (s *Server) handleESCluster(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	res, err := s.esMgr.ClusterOverview(r.Context(), conn, sec)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleESMapping(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	index := r.URL.Query().Get("index")
	res, err := s.esMgr.GetMapping(r.Context(), conn, sec, index)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleESExecute(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	env, _ := s.store.GetEnvironment(conn.EnvID)

	var body esdriver.ExecuteRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if strings.TrimSpace(body.Path) == "" {
		body.Path = "/"
	}
	if strings.TrimSpace(body.Method) == "" {
		body.Method = http.MethodGet
	}

	readOnly := env.ReadOnlyDefault || conn.Config.ReadOnly
	decision := guard.RefineReadOnlyDecision(guard.CheckES(env.Level, readOnly, body.Method, body.Path), env.ReadOnlyDefault, conn.Config.ReadOnly, conn.Name)
	summary := strings.ToUpper(strings.TrimSpace(body.Method)) + " " + strings.TrimSpace(body.Path)

	if decision.Action == guard.ActionBlock {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "es",
			Action:       "execute",
			Summary:      truncate(summary, 160),
			Status:       "blocked",
		})
		writeJSON(w, http.StatusForbidden, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}
	if decision.Action == guard.ActionRequireConfirm && !body.Confirmed {
		writeJSON(w, http.StatusConflict, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}

	res, err := s.esMgr.Execute(r.Context(), conn, sec, body)
	if err != nil {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "es",
			Action:       "execute",
			Summary:      truncate(summary, 160),
			Status:       "error",
		})
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}

	status := "ok"
	if res.StatusCode >= 400 {
		status = "error"
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        conn.EnvID,
		ConnectionID: conn.ID,
		Module:       "es",
		Action:       "execute",
		Summary:      truncate(summary, 160),
		Status:       status,
		DurationMs:   res.DurationMs,
	})
	writeJSON(w, http.StatusOK, res)
}

// --- Queries & Audit ---

func (s *Server) handleListQueries(w http.ResponseWriter, r *http.Request) {
	connID := r.URL.Query().Get("connection_id")
	list, err := s.store.ListSavedQueries(connID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleSaveQuery(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ConnectionID string `json:"connection_id"`
		Title        string `json:"title"`
		Kind         string `json:"kind"`
		Content      string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ConnectionID == "" || body.Title == "" {
		writeError(w, http.StatusBadRequest, "connection_id and title are required")
		return
	}
	q, err := s.store.SaveQuery(body.ConnectionID, body.Title, body.Kind, body.Content)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, q)
}

func (s *Server) handleUpdateQuery(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Title   string `json:"title"`
		Content string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Title) == "" {
		writeError(w, http.StatusBadRequest, "title is required")
		return
	}
	q, err := s.store.UpdateSavedQuery(id, strings.TrimSpace(body.Title), body.Content)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, q)
}

func (s *Server) handleDeleteQuery(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.DeleteSavedQuery(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListAudit(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	days, _ := strconv.Atoi(q.Get("days"))
	list, err := s.store.ListAuditLogsFiltered(storage.AuditLogFilter{
		Module:  q.Get("module"),
		Status:  q.Get("status"),
		Keyword: q.Get("keyword"),
		Days:    days,
		Limit:   limit,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func truncate(s string, max int) string {
	s = strings.TrimSpace(s)
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max]) + "..."
}
