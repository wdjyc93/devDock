package tunnel

import (
	"context"
	"errors"
	"fmt"
	"net"
	"sync"
	"time"

	"devdock/internal/storage"

	"golang.org/x/crypto/ssh"
)

type TunnelStatus struct {
	TunnelID    string    `json:"tunnel_id"`
	Name        string    `json:"name"`
	Address     string    `json:"address"`
	Connected   bool      `json:"connected"`
	ConnectedAt time.Time `json:"connected_at"`
	LastUsedAt  time.Time `json:"last_used_at"`
	RefCount    int       `json:"ref_count"`
}

type activeEntry struct {
	id          string
	name        string
	address     string
	client      *ssh.Client
	connectedAt time.Time
	lastUsedAt  time.Time
	uses        int
}

// Pool manages reusable in-memory SSH bastion clients so SQL, Redis, ES, and MQ
// drivers can tunnel traffic via custom DialContext without allocating local ports.
type Pool struct {
	store   *storage.Store
	mu      sync.Mutex
	entries map[string]*activeEntry
}

func NewPool(store *storage.Store) *Pool {
	return &Pool{
		store:   store,
		entries: make(map[string]*activeEntry),
	}
}

// DialContext opens a TCP connection either directly (when tunnelID == "") or
// multiplexed over the specified SSH bastion tunnel (supporting multi-hop JumpHost).
func (p *Pool) DialContext(ctx context.Context, tunnelID, network, addr string) (net.Conn, error) {
	if tunnelID == "" {
		var d net.Dialer
		d.Timeout = 10 * time.Second
		return d.DialContext(ctx, network, addr)
	}

	client, err := p.getOrConnect(ctx, tunnelID, map[string]bool{})
	if err != nil {
		return nil, fmt.Errorf("ssh tunnel %s: %w", tunnelID, err)
	}

	type dialResult struct {
		conn net.Conn
		err  error
	}
	ch := make(chan dialResult, 1)
	go func() {
		conn, err := client.Dial(network, addr)
		ch <- dialResult{conn: conn, err: err}
	}()

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case res := <-ch:
		if res.err != nil {
			// Evict potentially broken tunnel client so next call reconnects cleanly.
			p.Evict(tunnelID)
			return nil, res.err
		}
		return res.conn, nil
	}
}

func (p *Pool) getOrConnect(ctx context.Context, tunnelID string, visited map[string]bool) (*ssh.Client, error) {
	if visited[tunnelID] {
		return nil, errors.New("cyclic ssh jump_tunnel_id detected")
	}
	visited[tunnelID] = true

	p.mu.Lock()
	if entry, ok := p.entries[tunnelID]; ok {
		// Quick health probe via SSH keepalive request.
		_, _, err := entry.client.SendRequest("keepalive@devdock.local", true, nil)
		if err == nil {
			entry.lastUsedAt = time.Now().UTC()
			entry.uses++
			client := entry.client
			p.mu.Unlock()
			return client, nil
		}
		_ = entry.client.Close()
		delete(p.entries, tunnelID)
	}
	p.mu.Unlock()

	t, sec, err := p.store.GetTunnelWithSecret(tunnelID)
	if err != nil {
		return nil, fmt.Errorf("load tunnel config: %w", err)
	}

	sshCfg, err := buildSSHConfig(t, sec)
	if err != nil {
		return nil, err
	}
	targetAddr := net.JoinHostPort(t.Host, fmt.Sprintf("%d", t.Port))

	var rawConn net.Conn
	if t.JumpTunnelID != "" {
		jumpClient, err := p.getOrConnect(ctx, t.JumpTunnelID, visited)
		if err != nil {
			return nil, fmt.Errorf("jump host %s: %w", t.JumpTunnelID, err)
		}
		rawConn, err = jumpClient.Dial("tcp", targetAddr)
		if err != nil {
			return nil, fmt.Errorf("dial via jump host: %w", err)
		}
	} else {
		var d net.Dialer
		d.Timeout = 10 * time.Second
		rawConn, err = d.DialContext(ctx, "tcp", targetAddr)
		if err != nil {
			return nil, fmt.Errorf("dial bastion %s: %w", targetAddr, err)
		}
	}

	c, chans, reqs, err := ssh.NewClientConn(rawConn, targetAddr, sshCfg)
	if err != nil {
		_ = rawConn.Close()
		return nil, fmt.Errorf("ssh handshake: %w", err)
	}
	client := ssh.NewClient(c, chans, reqs)

	now := time.Now().UTC()
	p.mu.Lock()
	if old, exists := p.entries[tunnelID]; exists {
		_ = old.client.Close()
	}
	p.entries[tunnelID] = &activeEntry{
		id:          t.ID,
		name:        t.Name,
		address:     targetAddr,
		client:      client,
		connectedAt: now,
		lastUsedAt:  now,
		uses:        1,
	}
	p.mu.Unlock()
	return client, nil
}

// GetClient returns a healthy multiplexed SSH client for a saved tunnel ID.
func (p *Pool) GetClient(ctx context.Context, tunnelID string) (*ssh.Client, error) {
	return p.getOrConnect(ctx, tunnelID, map[string]bool{})
}

// DialSSH establishes a direct or jump-host-proxied SSH client using the pool.
func (p *Pool) DialSSH(ctx context.Context, jumpTunnelID, host string, port int, username, password, privateKey, passphrase string) (*ssh.Client, error) {
	if port <= 0 {
		port = 22
	}
	cfg, err := BuildSSHConfig(username, storage.SSHTunnelSecret{
		Password:   password,
		PrivateKey: privateKey,
		Passphrase: passphrase,
	})
	if err != nil {
		return nil, err
	}
	targetAddr := net.JoinHostPort(host, fmt.Sprintf("%d", port))

	var rawConn net.Conn
	if jumpTunnelID != "" {
		rawConn, err = p.DialContext(ctx, jumpTunnelID, "tcp", targetAddr)
	} else {
		var d net.Dialer
		d.Timeout = 10 * time.Second
		rawConn, err = d.DialContext(ctx, "tcp", targetAddr)
	}
	if err != nil {
		return nil, err
	}
	c, chans, reqs, err := ssh.NewClientConn(rawConn, targetAddr, cfg)
	if err != nil {
		_ = rawConn.Close()
		return nil, fmt.Errorf("ssh handshake: %w", err)
	}
	return ssh.NewClient(c, chans, reqs), nil
}

// Test verifies an SSH bastion configuration and returns latency and server version string.
func (p *Pool) Test(ctx context.Context, t storage.SSHTunnel, sec storage.SSHTunnelSecret) (int64, string, error) {
	start := time.Now()
	client, err := p.DialSSH(ctx, t.JumpTunnelID, t.Host, t.Port, t.Username, sec.Password, sec.PrivateKey, sec.Passphrase)
	if err != nil {
		return 0, "", err
	}
	serverVer := string(client.ServerVersion())
	_ = client.Close()
	return time.Since(start).Milliseconds(), serverVer, nil
}

func (p *Pool) Evict(tunnelID string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if entry, ok := p.entries[tunnelID]; ok {
		_ = entry.client.Close()
		delete(p.entries, tunnelID)
	}
}

func (p *Pool) Status() []TunnelStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]TunnelStatus, 0, len(p.entries))
	for _, e := range p.entries {
		out = append(out, TunnelStatus{
			TunnelID:    e.id,
			Name:        e.name,
			Address:     e.address,
			Connected:   true,
			ConnectedAt: e.connectedAt,
			LastUsedAt:  e.lastUsedAt,
			RefCount:    e.uses,
		})
	}
	return out
}

func (p *Pool) CloseAll() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for id, e := range p.entries {
		_ = e.client.Close()
		delete(p.entries, id)
	}
}

func buildSSHConfig(t storage.SSHTunnel, sec storage.SSHTunnelSecret) (*ssh.ClientConfig, error) {
	return BuildSSHConfig(t.Username, sec)
}

func BuildSSHConfig(username string, sec storage.SSHTunnelSecret) (*ssh.ClientConfig, error) {
	var auths []ssh.AuthMethod
	if sec.PrivateKey != "" {
		var (
			signer ssh.Signer
			err    error
		)
		if sec.Passphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase([]byte(sec.PrivateKey), []byte(sec.Passphrase))
		} else {
			signer, err = ssh.ParsePrivateKey([]byte(sec.PrivateKey))
		}
		if err != nil {
			return nil, fmt.Errorf("parse private key: %w", err)
		}
		auths = append(auths, ssh.PublicKeys(signer))
	}
	if sec.Password != "" {
		auths = append(auths, ssh.Password(sec.Password))
		auths = append(auths, ssh.KeyboardInteractive(func(user, instruction string, questions []string, echos []bool) ([]string, error) {
			ans := make([]string, len(questions))
			for i := range questions {
				ans[i] = sec.Password
			}
			return ans, nil
		}))
	}
	if len(auths) == 0 {
		return nil, errors.New("ssh requires password or private key")
	}
	return &ssh.ClientConfig{
		User:            username,
		Auth:            auths,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         10 * time.Second,
	}, nil
}
