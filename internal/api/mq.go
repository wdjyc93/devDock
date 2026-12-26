package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	kafkadriver "devdock/internal/drivers/kafka"
	rabbitmqdriver "devdock/internal/drivers/rabbitmq"
	"devdock/internal/guard"
	"devdock/internal/storage"
)

func (s *Server) enforceMQWriteGuard(
	w http.ResponseWriter,
	conn storage.Connection,
	module string,
	actionName string,
	summary string,
	dangerous bool,
	confirmed bool,
) bool {
	env, _ := s.store.GetEnvironment(conn.EnvID)
	readOnly := env.ReadOnlyDefault || conn.Config.ReadOnly
	decision := guard.RefineReadOnlyDecision(guard.CheckMQ(env.Level, readOnly, summary, dangerous), env.ReadOnlyDefault, conn.Config.ReadOnly, conn.Name)
	if decision.Action == guard.ActionBlock {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       module,
			Action:       actionName,
			Summary:      truncate(summary, 160),
			Status:       "blocked",
		})
		writeJSON(w, http.StatusForbidden, map[string]any{"error": decision.Reason, "guard": decision})
		return false
	}
	if decision.Action == guard.ActionRequireConfirm && !confirmed {
		writeJSON(w, http.StatusConflict, map[string]any{"error": decision.Reason, "guard": decision})
		return false
	}
	return true
}

// --- Kafka Endpoints ---

func (s *Server) handleKafkaOverview(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	ov, err := s.kafkaMgr.Overview(ctx, conn, sec)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, ov)
}

func (s *Server) handleKafkaTopicDetail(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	topic := strings.TrimSpace(r.URL.Query().Get("topic"))
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	detail, err := s.kafkaMgr.TopicDetail(ctx, conn, sec, topic)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleKafkaGroupDetail(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	group := strings.TrimSpace(r.URL.Query().Get("group"))
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	detail, err := s.kafkaMgr.ConsumerGroupDetail(ctx, conn, sec, group)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleKafkaPeek(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	var req kafkadriver.PeekRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	res, err := s.kafkaMgr.PeekMessages(ctx, conn, sec, req)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleKafkaProduce(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	var body struct {
		kafkadriver.ProduceRequest
		Confirmed bool `json:"confirmed"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	summary := fmt.Sprintf("生产消息到 Topic %s", strings.TrimSpace(body.Topic))
	if !s.enforceMQWriteGuard(w, conn, "kafka", "PRODUCE", summary, false, body.Confirmed) {
		return
	}

	start := time.Now()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	res, err := s.kafkaMgr.ProduceMessage(ctx, conn, sec, body.ProduceRequest)
	durMs := time.Since(start).Milliseconds()
	if err != nil {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "kafka",
			Action:       "PRODUCE",
			Summary:      truncate(summary, 160),
			Status:       "error",
			DurationMs:   durMs,
		})
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        conn.EnvID,
		ConnectionID: conn.ID,
		Module:       "kafka",
		Action:       "PRODUCE",
		Summary:      truncate(fmt.Sprintf("%s (partition=%d offset=%d)", summary, res.Partition, res.Offset), 160),
		Status:       "ok",
		DurationMs:   durMs,
	})
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleKafkaCreateTopic(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	var body struct {
		kafkadriver.CreateTopicRequest
		Confirmed bool `json:"confirmed"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	summary := fmt.Sprintf("创建 Topic %s (partitions=%d)", strings.TrimSpace(body.Topic), body.Partitions)
	if !s.enforceMQWriteGuard(w, conn, "kafka", "CREATE_TOPIC", summary, false, body.Confirmed) {
		return
	}
	start := time.Now()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := s.kafkaMgr.CreateTopic(ctx, conn, sec, body.CreateTopicRequest); err != nil {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "kafka",
			Action:       "CREATE_TOPIC",
			Summary:      truncate(summary, 160),
			Status:       "error",
			DurationMs:   time.Since(start).Milliseconds(),
		})
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        conn.EnvID,
		ConnectionID: conn.ID,
		Module:       "kafka",
		Action:       "CREATE_TOPIC",
		Summary:      truncate(summary, 160),
		Status:       "ok",
		DurationMs:   time.Since(start).Milliseconds(),
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleKafkaDeleteTopic(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	topic := strings.TrimSpace(r.URL.Query().Get("topic"))
	confirmed := r.URL.Query().Get("confirmed") == "true"
	summary := fmt.Sprintf("删除 Topic %s", topic)
	if !s.enforceMQWriteGuard(w, conn, "kafka", "DELETE_TOPIC", summary, true, confirmed) {
		return
	}
	start := time.Now()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := s.kafkaMgr.DeleteTopic(ctx, conn, sec, topic); err != nil {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "kafka",
			Action:       "DELETE_TOPIC",
			Summary:      truncate(summary, 160),
			Status:       "error",
			DurationMs:   time.Since(start).Milliseconds(),
		})
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        conn.EnvID,
		ConnectionID: conn.ID,
		Module:       "kafka",
		Action:       "DELETE_TOPIC",
		Summary:      truncate(summary, 160),
		Status:       "ok",
		DurationMs:   time.Since(start).Milliseconds(),
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- RabbitMQ Endpoints ---

func (s *Server) handleRabbitMQOverview(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	vhost := r.URL.Query().Get("vhost")
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	ov, err := s.rabbitMgr.Overview(ctx, conn, sec, vhost)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, ov)
}

func (s *Server) handleRabbitMQPeek(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	var req rabbitmqdriver.PeekRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	res, err := s.rabbitMgr.SafePeek(ctx, conn, sec, req)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleRabbitMQPublish(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	var body struct {
		rabbitmqdriver.PublishRequest
		Confirmed bool `json:"confirmed"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	exLabel := strings.TrimSpace(body.Exchange)
	if exLabel == "" {
		exLabel = "(default)"
	}
	summary := fmt.Sprintf("发送消息至 Exchange %s / routingKey=%s", exLabel, strings.TrimSpace(body.RoutingKey))
	if !s.enforceMQWriteGuard(w, conn, "rabbitmq", "PUBLISH", summary, false, body.Confirmed) {
		return
	}

	start := time.Now()
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	if err := s.rabbitMgr.Publish(ctx, conn, sec, body.PublishRequest); err != nil {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "rabbitmq",
			Action:       "PUBLISH",
			Summary:      truncate(summary, 160),
			Status:       "error",
			DurationMs:   time.Since(start).Milliseconds(),
		})
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        conn.EnvID,
		ConnectionID: conn.ID,
		Module:       "rabbitmq",
		Action:       "PUBLISH",
		Summary:      truncate(summary, 160),
		Status:       "ok",
		DurationMs:   time.Since(start).Milliseconds(),
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRabbitMQPurge(w http.ResponseWriter, r *http.Request) {
	conn, sec, err := s.store.GetConnectionWithSecret(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	var body struct {
		rabbitmqdriver.PurgeRequest
		Confirmed bool `json:"confirmed"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	summary := fmt.Sprintf("清空队列 %s", strings.TrimSpace(body.Queue))
	if !s.enforceMQWriteGuard(w, conn, "rabbitmq", "PURGE_QUEUE", summary, true, body.Confirmed) {
		return
	}

	start := time.Now()
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	purged, err := s.rabbitMgr.PurgeQueue(ctx, conn, sec, body.PurgeRequest)
	if err != nil {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "rabbitmq",
			Action:       "PURGE_QUEUE",
			Summary:      truncate(summary, 160),
			Status:       "error",
			DurationMs:   time.Since(start).Milliseconds(),
		})
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        conn.EnvID,
		ConnectionID: conn.ID,
		Module:       "rabbitmq",
		Action:       "PURGE_QUEUE",
		Summary:      truncate(fmt.Sprintf("%s (清除 %d 条)", summary, purged), 160),
		Status:       "ok",
		DurationMs:   time.Since(start).Milliseconds(),
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "purged": purged})
}
