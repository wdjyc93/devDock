package kafkadriver

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"devdock/internal/storage"
	"devdock/internal/tunnel"

	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kgo"
	"github.com/twmb/franz-go/pkg/sasl/plain"
	"github.com/twmb/franz-go/pkg/sasl/scram"
)

type TestResult struct {
	OK        bool   `json:"ok"`
	LatencyMs int64  `json:"latency_ms"`
	Version   string `json:"version"`
	Message   string `json:"message,omitempty"`
}

type BrokerInfo struct {
	NodeID int32  `json:"node_id"`
	Host   string `json:"host"`
	Port   int32  `json:"port"`
	Rack   string `json:"rack,omitempty"`
}

type TopicSummary struct {
	Name          string `json:"name"`
	Partitions    int    `json:"partitions"`
	Internal      bool   `json:"internal"`
	TotalMessages int64  `json:"total_messages"`
}

type ConsumerGroupSummary struct {
	Group        string `json:"group"`
	State        string `json:"state"`
	ProtocolType string `json:"protocol_type,omitempty"`
	Coordinator  int32  `json:"coordinator"`
}

type Overview struct {
	ClusterID      string                 `json:"cluster_id"`
	ControllerID   int32                  `json:"controller_id"`
	Brokers        []BrokerInfo           `json:"brokers"`
	Topics         []TopicSummary         `json:"topics"`
	ConsumerGroups []ConsumerGroupSummary `json:"consumer_groups"`
}

type PartitionDetail struct {
	Partition    int32   `json:"partition"`
	Leader       int32   `json:"leader"`
	Replicas     []int32 `json:"replicas"`
	ISR          []int32 `json:"isr"`
	StartOffset  int64   `json:"start_offset"`
	EndOffset    int64   `json:"end_offset"`
	MessageCount int64   `json:"message_count"`
}

type GroupPartitionLag struct {
	Group           string `json:"group"`
	State           string `json:"state"`
	Partition       int32  `json:"partition"`
	CommittedOffset int64  `json:"committed_offset"`
	EndOffset       int64  `json:"end_offset"`
	Lag             int64  `json:"lag"`
}

type TopicConfigItem struct {
	Key    string `json:"key"`
	Value  string `json:"value"`
	Source string `json:"source,omitempty"`
}

type TopicDetail struct {
	Topic       string              `json:"topic"`
	Internal    bool                `json:"internal"`
	Partitions  []PartitionDetail   `json:"partitions"`
	GroupLags   []GroupPartitionLag `json:"group_lags"`
	TotalLag    int64               `json:"total_lag"`
	TotalMsgs   int64               `json:"total_messages"`
	Configs     []TopicConfigItem   `json:"configs"`
}

type GroupTopicLag struct {
	Topic           string `json:"topic"`
	Partition       int32  `json:"partition"`
	CommittedOffset int64  `json:"committed_offset"`
	EndOffset       int64  `json:"end_offset"`
	Lag             int64  `json:"lag"`
}

type GroupMemberInfo struct {
	MemberID   string `json:"member_id"`
	ClientID   string `json:"client_id"`
	ClientHost string `json:"client_host"`
}

type ConsumerGroupDetail struct {
	Group        string            `json:"group"`
	State        string            `json:"state"`
	ProtocolType string            `json:"protocol_type,omitempty"`
	Protocol     string            `json:"protocol,omitempty"`
	Coordinator  int32             `json:"coordinator"`
	Members      []GroupMemberInfo `json:"members"`
	Offsets      []GroupTopicLag   `json:"offsets"`
	TotalLag     int64             `json:"total_lag"`
}

type RecordHeader struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

type PeekRequest struct {
	Topic     string `json:"topic"`
	Partition int32  `json:"partition"` // -1 for all partitions
	Mode      string `json:"mode"`      // latest | earliest | offset
	Offset    int64  `json:"offset"`
	Limit     int    `json:"limit"`
	Filter    string `json:"filter"`
}

type MessageRecord struct {
	Topic     string         `json:"topic"`
	Partition int32          `json:"partition"`
	Offset    int64          `json:"offset"`
	Timestamp string         `json:"timestamp"`
	Key       string         `json:"key"`
	Value     string         `json:"value"`
	IsBinary  bool           `json:"is_binary,omitempty"`
	Headers   []RecordHeader `json:"headers,omitempty"`
	SizeBytes int            `json:"size_bytes"`
}

type PeekResult struct {
	Topic    string          `json:"topic"`
	Messages []MessageRecord `json:"messages"`
	Scanned  int             `json:"scanned"`
	Duration int64           `json:"duration_ms"`
}

type ProduceRequest struct {
	Topic     string         `json:"topic"`
	Partition int32          `json:"partition"` // -1 for automatic partitioner
	Key       string         `json:"key"`
	Value     string         `json:"value"`
	Headers   []RecordHeader `json:"headers,omitempty"`
}

type ProduceResult struct {
	Topic     string `json:"topic"`
	Partition int32  `json:"partition"`
	Offset    int64  `json:"offset"`
	Timestamp string `json:"timestamp"`
}

type CreateTopicRequest struct {
	Topic             string `json:"topic"`
	Partitions        int32  `json:"partitions"`
	ReplicationFactor int16  `json:"replication_factor"`
}

type Manager struct {
	tunnels *tunnel.Pool
	mu      sync.Mutex
}

func NewManager(tunnels *tunnel.Pool) *Manager {
	return &Manager{tunnels: tunnels}
}

func (m *Manager) Evict(_ string) {}
func (m *Manager) CloseAll()      {}

func parseBrokers(host string, port int) []string {
	if port <= 0 {
		port = 9092
	}
	raw := strings.TrimSpace(host)
	raw = strings.TrimPrefix(raw, "kafka://")
	if raw == "" {
		return []string{fmt.Sprintf("127.0.0.1:%d", port)}
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		item := strings.TrimSpace(part)
		if item == "" {
			continue
		}
		if _, _, err := net.SplitHostPort(item); err == nil {
			out = append(out, item)
		} else {
			out = append(out, net.JoinHostPort(item, strconv.Itoa(port)))
		}
	}
	if len(out) == 0 {
		return []string{fmt.Sprintf("127.0.0.1:%d", port)}
	}
	return out
}

func (m *Manager) buildClientOpts(conn storage.Connection, sec storage.ConnectionSecret, extra ...kgo.Opt) []kgo.Opt {
	brokers := parseBrokers(conn.Config.Host, conn.Config.Port)
	opts := []kgo.Opt{
		kgo.SeedBrokers(brokers...),
		kgo.RequestTimeoutOverhead(10 * time.Second),
		kgo.ConnIdleTimeout(30 * time.Second),
		kgo.Dialer(func(ctx context.Context, network, addr string) (net.Conn, error) {
			rawConn, err := m.tunnels.DialContext(ctx, conn.TunnelID, network, addr)
			if err != nil {
				return nil, err
			}
			if conn.Config.TLS {
				hostOnly, _, splitErr := net.SplitHostPort(addr)
				if splitErr != nil {
					hostOnly = addr
				}
				tlsConn := tls.Client(rawConn, &tls.Config{
					ServerName:         hostOnly,
					InsecureSkipVerify: conn.Config.SkipTLSVerify,
				})
				if err := tlsConn.HandshakeContext(ctx); err != nil {
					_ = rawConn.Close()
					return nil, err
				}
				return tlsConn, nil
			}
			return rawConn, nil
		}),
	}

	user := strings.TrimSpace(conn.Config.Username)
	pass := sec.Password
	mech := strings.ToUpper(strings.TrimSpace(conn.Config.SASLMechanism))
	if user != "" || pass != "" {
		switch mech {
		case "SCRAM-SHA-256":
			opts = append(opts, kgo.SASL(scram.Sha256(func(context.Context) (scram.Auth, error) {
				return scram.Auth{User: user, Pass: pass}, nil
			})))
		case "SCRAM-SHA-512":
			opts = append(opts, kgo.SASL(scram.Sha512(func(context.Context) (scram.Auth, error) {
				return scram.Auth{User: user, Pass: pass}, nil
			})))
		default:
			opts = append(opts, kgo.SASL(plain.Plain(func(context.Context) (plain.Auth, error) {
				return plain.Auth{User: user, Pass: pass}, nil
			})))
		}
	}

	opts = append(opts, extra...)
	return opts
}

func (m *Manager) newClient(conn storage.Connection, sec storage.ConnectionSecret, extra ...kgo.Opt) (*kgo.Client, error) {
	return kgo.NewClient(m.buildClientOpts(conn, sec, extra...)...)
}

func (m *Manager) Test(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) TestResult {
	start := time.Now()
	cl, err := m.newClient(conn, sec)
	if err != nil {
		return TestResult{OK: false, Message: err.Error()}
	}
	defer cl.Close()

	adm := kadm.NewClient(cl)
	meta, err := adm.BrokerMetadata(ctx)
	if err != nil {
		return TestResult{OK: false, Message: err.Error()}
	}
	summary := fmt.Sprintf("Kafka · %d Broker(s)", len(meta.Brokers))
	if meta.Cluster != "" {
		summary += " · " + meta.Cluster
	}
	return TestResult{
		OK:        true,
		LatencyMs: time.Since(start).Milliseconds(),
		Version:   summary,
	}
}

func (m *Manager) Overview(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) (Overview, error) {
	cl, err := m.newClient(conn, sec)
	if err != nil {
		return Overview{}, err
	}
	defer cl.Close()
	adm := kadm.NewClient(cl)

	meta, err := adm.Metadata(ctx)
	if err != nil {
		return Overview{}, err
	}

	brokers := make([]BrokerInfo, 0, len(meta.Brokers))
	for _, b := range meta.Brokers {
		rack := ""
		if b.Rack != nil {
			rack = *b.Rack
		}
		brokers = append(brokers, BrokerInfo{
			NodeID: b.NodeID,
			Host:   b.Host,
			Port:   b.Port,
			Rack:   rack,
		})
	}

	topicNames := make([]string, 0, len(meta.Topics))
	for name := range meta.Topics {
		topicNames = append(topicNames, name)
	}
	startOffsets, _ := adm.ListStartOffsets(ctx, topicNames...)
	endOffsets, _ := adm.ListEndOffsets(ctx, topicNames...)

	topics := make([]TopicSummary, 0, len(meta.Topics))
	for name, td := range meta.Topics {
		if td.Err != nil {
			continue
		}
		var totalMsgs int64
		for p := range td.Partitions {
			so, okS := startOffsets.Lookup(name, p)
			eo, okE := endOffsets.Lookup(name, p)
			if okS && okE && eo.Offset > so.Offset && so.Offset >= 0 {
				totalMsgs += eo.Offset - so.Offset
			}
		}
		topics = append(topics, TopicSummary{
			Name:          name,
			Partitions:    len(td.Partitions),
			Internal:      td.IsInternal,
			TotalMessages: totalMsgs,
		})
	}
	sort.Slice(topics, func(i, j int) bool {
		if topics[i].Internal != topics[j].Internal {
			return !topics[i].Internal
		}
		return topics[i].Name < topics[j].Name
	})

	listedGroups, _ := adm.ListGroups(ctx)
	groups := make([]ConsumerGroupSummary, 0, len(listedGroups))
	for _, g := range listedGroups {
		groups = append(groups, ConsumerGroupSummary{
			Group:        g.Group,
			State:        g.State,
			ProtocolType: g.ProtocolType,
			Coordinator:  g.Coordinator,
		})
	}
	sort.Slice(groups, func(i, j int) bool { return groups[i].Group < groups[j].Group })

	return Overview{
		ClusterID:      meta.Cluster,
		ControllerID:   meta.Controller,
		Brokers:        brokers,
		Topics:         topics,
		ConsumerGroups: groups,
	}, nil
}

func (m *Manager) TopicDetail(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, topic string) (TopicDetail, error) {
	topic = strings.TrimSpace(topic)
	if topic == "" {
		return TopicDetail{}, errors.New("topic 不能为空")
	}
	cl, err := m.newClient(conn, sec)
	if err != nil {
		return TopicDetail{}, err
	}
	defer cl.Close()
	adm := kadm.NewClient(cl)

	meta, err := adm.Metadata(ctx, topic)
	if err != nil {
		return TopicDetail{}, err
	}
	td, ok := meta.Topics[topic]
	if !ok {
		return TopicDetail{}, fmt.Errorf("Topic %q 不存在", topic)
	}
	if td.Err != nil {
		return TopicDetail{}, td.Err
	}

	startOffsets, _ := adm.ListStartOffsets(ctx, topic)
	endOffsets, _ := adm.ListEndOffsets(ctx, topic)

	endByPart := make(map[int32]int64, len(td.Partitions))
	partitions := make([]PartitionDetail, 0, len(td.Partitions))
	var totalMsgs int64
	for _, p := range td.Partitions {
		so, okS := startOffsets.Lookup(topic, p.Partition)
		eo, okE := endOffsets.Lookup(topic, p.Partition)
		var sVal, eVal int64
		if okS && so.Offset >= 0 {
			sVal = so.Offset
		}
		if okE && eo.Offset >= 0 {
			eVal = eo.Offset
		}
		cnt := int64(0)
		if eVal > sVal {
			cnt = eVal - sVal
		}
		totalMsgs += cnt
		endByPart[p.Partition] = eVal
		partitions = append(partitions, PartitionDetail{
			Partition:    p.Partition,
			Leader:       p.Leader,
			Replicas:     p.Replicas,
			ISR:          p.ISR,
			StartOffset:  sVal,
			EndOffset:    eVal,
			MessageCount: cnt,
		})
	}
	sort.Slice(partitions, func(i, j int) bool { return partitions[i].Partition < partitions[j].Partition })

	// Inspect topic configs
	var configs []TopicConfigItem
	if cfgRes, cfgErr := adm.DescribeTopicConfigs(ctx, topic); cfgErr == nil {
		for _, rc := range cfgRes {
			if rc.Err != nil {
				continue
			}
			for _, c := range rc.Configs {
				val := c.MaybeValue()
				if val == "" || c.Sensitive {
					continue
				}
				src := c.Source.String()
				if strings.Contains(strings.ToUpper(src), "DYNAMIC_TOPIC") ||
					c.Key == "retention.ms" ||
					c.Key == "cleanup.policy" ||
					c.Key == "compression.type" ||
					c.Key == "max.message.bytes" ||
					c.Key == "segment.bytes" {
					configs = append(configs, TopicConfigItem{
						Key:    c.Key,
						Value:  val,
						Source: src,
					})
				}
			}
		}
	}
	sort.Slice(configs, func(i, j int) bool { return configs[i].Key < configs[j].Key })

	// Calculate per-consumer-group partition lag for this topic
	var groupLags []GroupPartitionLag
	var totalLag int64
	if listedGroups, gErr := adm.ListGroups(ctx); gErr == nil && len(listedGroups) > 0 {
		groupNames := make([]string, 0, len(listedGroups))
		stateMap := make(map[string]string, len(listedGroups))
		for _, g := range listedGroups {
			groupNames = append(groupNames, g.Group)
			stateMap[g.Group] = g.State
		}
		for _, gName := range groupNames {
			offs, oErr := adm.FetchOffsets(ctx, gName)
			if oErr != nil {
				continue
			}
			pMap, exists := offs[topic]
			if !exists {
				continue
			}
			for partID, offResp := range pMap {
				if offResp.Err != nil {
					continue
				}
				endOff := endByPart[partID]
				lag := endOff - offResp.At
				if lag < 0 {
					lag = 0
				}
				totalLag += lag
				groupLags = append(groupLags, GroupPartitionLag{
					Group:           gName,
					State:           stateMap[gName],
					Partition:       partID,
					CommittedOffset: offResp.At,
					EndOffset:       endOff,
					Lag:             lag,
				})
			}
		}
	}
	sort.Slice(groupLags, func(i, j int) bool {
		if groupLags[i].Group != groupLags[j].Group {
			return groupLags[i].Group < groupLags[j].Group
		}
		return groupLags[i].Partition < groupLags[j].Partition
	})

	return TopicDetail{
		Topic:      topic,
		Internal:   td.IsInternal,
		Partitions: partitions,
		GroupLags:  groupLags,
		TotalLag:   totalLag,
		TotalMsgs:  totalMsgs,
		Configs:    configs,
	}, nil
}

func (m *Manager) ConsumerGroupDetail(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, groupID string) (ConsumerGroupDetail, error) {
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return ConsumerGroupDetail{}, errors.New("consumer group 不能为空")
	}
	cl, err := m.newClient(conn, sec)
	if err != nil {
		return ConsumerGroupDetail{}, err
	}
	defer cl.Close()
	adm := kadm.NewClient(cl)

	described, err := adm.DescribeGroups(ctx, groupID)
	if err != nil {
		return ConsumerGroupDetail{}, err
	}
	dg, ok := described[groupID]
	if !ok {
		return ConsumerGroupDetail{}, fmt.Errorf("Consumer Group %q 不存在", groupID)
	}
	if dg.Err != nil {
		return ConsumerGroupDetail{}, dg.Err
	}

	members := make([]GroupMemberInfo, 0, len(dg.Members))
	for _, mem := range dg.Members {
		members = append(members, GroupMemberInfo{
			MemberID:   mem.MemberID,
			ClientID:   mem.ClientID,
			ClientHost: mem.ClientHost,
		})
	}

	offs, err := adm.FetchOffsets(ctx, groupID)
	if err != nil {
		return ConsumerGroupDetail{}, err
	}
	topicSet := make([]string, 0, len(offs))
	for t := range offs {
		topicSet = append(topicSet, t)
	}
	endOffsets, _ := adm.ListEndOffsets(ctx, topicSet...)

	var outOffsets []GroupTopicLag
	var totalLag int64
	for topic, pMap := range offs {
		for partID, offResp := range pMap {
			if offResp.Err != nil {
				continue
			}
			var endOff int64
			if eo, okE := endOffsets.Lookup(topic, partID); okE && eo.Offset >= 0 {
				endOff = eo.Offset
			}
			lag := endOff - offResp.At
			if lag < 0 {
				lag = 0
			}
			totalLag += lag
			outOffsets = append(outOffsets, GroupTopicLag{
				Topic:           topic,
				Partition:       partID,
				CommittedOffset: offResp.At,
				EndOffset:       endOff,
				Lag:             lag,
			})
		}
	}
	sort.Slice(outOffsets, func(i, j int) bool {
		if outOffsets[i].Topic != outOffsets[j].Topic {
			return outOffsets[i].Topic < outOffsets[j].Topic
		}
		return outOffsets[i].Partition < outOffsets[j].Partition
	})

	return ConsumerGroupDetail{
		Group:        dg.Group,
		State:        dg.State,
		ProtocolType: dg.ProtocolType,
		Protocol:     dg.Protocol,
		Coordinator:  dg.Coordinator.NodeID,
		Members:      members,
		Offsets:      outOffsets,
		TotalLag:     totalLag,
	}, nil
}

func (m *Manager) PeekMessages(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, req PeekRequest) (PeekResult, error) {
	topic := strings.TrimSpace(req.Topic)
	if topic == "" {
		return PeekResult{}, errors.New("topic 不能为空")
	}
	limit := req.Limit
	if limit <= 0 {
		limit = 30
	} else if limit > 100 {
		limit = 100
	}
	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode == "" {
		mode = "latest"
	}

	start := time.Now()
	admCl, err := m.newClient(conn, sec)
	if err != nil {
		return PeekResult{}, err
	}
	adm := kadm.NewClient(admCl)
	startOffs, err := adm.ListStartOffsets(ctx, topic)
	if err != nil {
		admCl.Close()
		return PeekResult{}, err
	}
	endOffs, err := adm.ListEndOffsets(ctx, topic)
	admCl.Close()
	if err != nil {
		return PeekResult{}, err
	}

	topicEnd, ok := endOffs[topic]
	if !ok || len(topicEnd) == 0 {
		return PeekResult{Topic: topic, Messages: []MessageRecord{}, Duration: time.Since(start).Milliseconds()}, nil
	}

	consumeMap := make(map[int32]kgo.Offset)
	targetEndByPart := make(map[int32]int64)
	perPartCount := int64(limit)
	if req.Partition < 0 && len(topicEnd) > 1 {
		perPartCount = int64(limit)
	}

	for partID, eo := range topicEnd {
		if req.Partition >= 0 && partID != req.Partition {
			continue
		}
		if eo.Err != nil || eo.Offset <= 0 {
			continue
		}
		var startVal int64
		if so, okS := startOffs.Lookup(topic, partID); okS && so.Offset >= 0 {
			startVal = so.Offset
		}
		if eo.Offset <= startVal {
			continue
		}

		var seekAt int64
		switch mode {
		case "earliest":
			seekAt = startVal
		case "offset":
			seekAt = req.Offset
			if seekAt < startVal {
				seekAt = startVal
			}
			if seekAt >= eo.Offset {
				continue
			}
		default: // latest
			seekAt = eo.Offset - perPartCount
			if seekAt < startVal {
				seekAt = startVal
			}
		}
		consumeMap[partID] = kgo.NewOffset().At(seekAt)
		targetEndByPart[partID] = eo.Offset
	}

	if len(consumeMap) == 0 {
		return PeekResult{Topic: topic, Messages: []MessageRecord{}, Duration: time.Since(start).Milliseconds()}, nil
	}

	consumerCl, err := m.newClient(
		conn,
		sec,
		kgo.ConsumePartitions(map[string]map[int32]kgo.Offset{topic: consumeMap}),
	)
	if err != nil {
		return PeekResult{}, err
	}
	defer consumerCl.Close()

	filterLower := strings.ToLower(strings.TrimSpace(req.Filter))
	pollCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	var collected []MessageRecord
	scanned := 0
	doneParts := make(map[int32]bool, len(targetEndByPart))

	for len(doneParts) < len(targetEndByPart) {
		fetches := consumerCl.PollFetches(pollCtx)
		if fetches.IsClientClosed() || pollCtx.Err() != nil {
			break
		}
		var batchCount int
		fetches.EachRecord(func(r *kgo.Record) {
			batchCount++
			scanned++
			endTarget := targetEndByPart[r.Partition]
			if r.Offset >= endTarget-1 {
				doneParts[r.Partition] = true
			}
			if r.Offset >= endTarget {
				return
			}
			rec := toMessageRecord(r)
			if filterLower != "" {
				if !strings.Contains(strings.ToLower(rec.Key), filterLower) &&
					!strings.Contains(strings.ToLower(rec.Value), filterLower) {
					return
				}
			}
			collected = append(collected, rec)
		})
		if mode != "latest" && len(collected) >= limit {
			break
		}
		if batchCount == 0 && len(collected) > 0 {
			break
		}
	}

	if mode == "latest" {
		sort.Slice(collected, func(i, j int) bool {
			if collected[i].Timestamp != collected[j].Timestamp {
				return collected[i].Timestamp > collected[j].Timestamp
			}
			if collected[i].Partition != collected[j].Partition {
				return collected[i].Partition < collected[j].Partition
			}
			return collected[i].Offset > collected[j].Offset
		})
	} else {
		sort.Slice(collected, func(i, j int) bool {
			if collected[i].Partition != collected[j].Partition {
				return collected[i].Partition < collected[j].Partition
			}
			return collected[i].Offset < collected[j].Offset
		})
	}
	if len(collected) > limit {
		collected = collected[:limit]
	}
	if collected == nil {
		collected = []MessageRecord{}
	}

	return PeekResult{
		Topic:    topic,
		Messages: collected,
		Scanned:  scanned,
		Duration: time.Since(start).Milliseconds(),
	}, nil
}

func toMessageRecord(r *kgo.Record) MessageRecord {
	valStr := ""
	isBin := false
	if len(r.Value) > 0 {
		if utf8.Valid(r.Value) {
			valStr = string(r.Value)
		} else {
			isBin = true
			valStr = fmt.Sprintf("<binary %d bytes>", len(r.Value))
		}
	}
	keyStr := ""
	if len(r.Key) > 0 {
		if utf8.Valid(r.Key) {
			keyStr = string(r.Key)
		} else {
			keyStr = fmt.Sprintf("0x%x", r.Key)
		}
	}
	headers := make([]RecordHeader, 0, len(r.Headers))
	for _, h := range r.Headers {
		hv := ""
		if utf8.Valid(h.Value) {
			hv = string(h.Value)
		} else {
			hv = fmt.Sprintf("0x%x", h.Value)
		}
		headers = append(headers, RecordHeader{Key: h.Key, Value: hv})
	}
	return MessageRecord{
		Topic:     r.Topic,
		Partition: r.Partition,
		Offset:    r.Offset,
		Timestamp: r.Timestamp.UTC().Format(time.RFC3339),
		Key:       keyStr,
		Value:     valStr,
		IsBinary:  isBin,
		Headers:   headers,
		SizeBytes: len(r.Key) + len(r.Value),
	}
}

func (m *Manager) ProduceMessage(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, req ProduceRequest) (ProduceResult, error) {
	topic := strings.TrimSpace(req.Topic)
	if topic == "" {
		return ProduceResult{}, errors.New("topic 不能为空")
	}

	var extra []kgo.Opt
	if req.Partition >= 0 {
		extra = append(extra, kgo.RecordPartitioner(kgo.ManualPartitioner()))
	}
	cl, err := m.newClient(conn, sec, extra...)
	if err != nil {
		return ProduceResult{}, err
	}
	defer cl.Close()

	rec := &kgo.Record{
		Topic: topic,
		Value: []byte(req.Value),
	}
	if req.Key != "" {
		rec.Key = []byte(req.Key)
	}
	if req.Partition >= 0 {
		rec.Partition = req.Partition
	}
	for _, h := range req.Headers {
		if strings.TrimSpace(h.Key) == "" {
			continue
		}
		rec.Headers = append(rec.Headers, kgo.RecordHeader{
			Key:   strings.TrimSpace(h.Key),
			Value: []byte(h.Value),
		})
	}

	res := cl.ProduceSync(ctx, rec)
	if err := res.FirstErr(); err != nil {
		return ProduceResult{}, err
	}
	produced := res[0].Record
	return ProduceResult{
		Topic:     produced.Topic,
		Partition: produced.Partition,
		Offset:    produced.Offset,
		Timestamp: produced.Timestamp.UTC().Format(time.RFC3339),
	}, nil
}

func (m *Manager) CreateTopic(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, req CreateTopicRequest) error {
	topic := strings.TrimSpace(req.Topic)
	if topic == "" {
		return errors.New("topic 名称不能为空")
	}
	parts := req.Partitions
	if parts <= 0 {
		parts = 1
	}
	rf := req.ReplicationFactor
	if rf <= 0 {
		rf = 1
	}
	cl, err := m.newClient(conn, sec)
	if err != nil {
		return err
	}
	defer cl.Close()
	adm := kadm.NewClient(cl)
	resp, err := adm.CreateTopic(ctx, parts, rf, nil, topic)
	if err != nil {
		return err
	}
	return resp.Err
}

func (m *Manager) DeleteTopic(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, topic string) error {
	topic = strings.TrimSpace(topic)
	if topic == "" {
		return errors.New("topic 名称不能为空")
	}
	cl, err := m.newClient(conn, sec)
	if err != nil {
		return err
	}
	defer cl.Close()
	adm := kadm.NewClient(cl)
	resp, err := adm.DeleteTopic(ctx, topic)
	if err != nil {
		return err
	}
	return resp.Err
}
