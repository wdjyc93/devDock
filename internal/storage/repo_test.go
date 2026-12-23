package storage

import (
	"testing"

	"devdock/internal/vault"
)

func TestUpdateConnectionPreservesJumpServerMetadata(t *testing.T) {
	dir := t.TempDir()
	cipher, err := vault.NewFromDir(dir)
	if err != nil {
		t.Fatalf("NewFromDir: %v", err)
	}
	store, err := Open(dir, cipher)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	created, err := store.CreateConnection(ConnectionInput{
		EnvID: "env_prod",
		Type:  "mysql",
		Name:  "腾讯云_数仓_sharkcloud_10.102.4.39",
		Config: ConnectionConfig{
			Host:                     "jumpserver.xjjk.com",
			Port:                     5525,
			Username:                 "tok-user-1",
			ReadOnly:                 true,
			JumpServerAssetID:        "asset-123",
			JumpServerAssetName:      "腾讯云_数仓_sharkcloud_10.102.4.39",
			JumpServerAccount:        "acc-456",
			JumpServerProtocol:       "mysql",
			JumpServerTokenExpiresAt: "2026-12-22T12:00:00Z",
			JumpServerTokenReusable:  true,
		},
		Password: "secret-password",
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}

	// Simulate editing name/notes via generic connection modal without JumpServer fields.
	updated, err := store.UpdateConnection(created.ID, ConnectionInput{
		EnvID: "env_prod",
		Type:  "mysql",
		Name:  "腾讯云_数仓_sharkcloud",
		Config: ConnectionConfig{
			Host:     "jumpserver.xjjk.com",
			Port:     5525,
			Username: "tok-user-1",
			ReadOnly: true,
			Notes:    "renamed",
		},
	})
	if err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}

	if updated.Config.JumpServerAssetID != "asset-123" ||
		updated.Config.JumpServerAccount != "acc-456" ||
		updated.Config.JumpServerProtocol != "mysql" ||
		updated.Config.JumpServerTokenExpiresAt != "2026-12-22T12:00:00Z" ||
		!updated.Config.JumpServerTokenReusable {
		t.Fatalf("expected JumpServer metadata to be preserved, got %+v", updated.Config)
	}

	// Changing host/port to a different non-JumpServer target should not keep JumpServer binding.
	repurposed, err := store.UpdateConnection(created.ID, ConnectionInput{
		EnvID: "env_prod",
		Type:  "mysql",
		Name:  "Direct MySQL",
		Config: ConnectionConfig{
			Host:     "127.0.0.1",
			Port:     3306,
			Username: "root",
		},
	})
	if err != nil {
		t.Fatalf("UpdateConnection repurpose: %v", err)
	}
	if repurposed.Config.JumpServerAssetID != "" {
		t.Fatalf("expected JumpServer metadata cleared when host/port changed, got %+v", repurposed.Config)
	}
}

func TestConnectionKnowledgeBaseCRUD(t *testing.T) {
	dir := t.TempDir()
	cipher, err := vault.NewFromDir(dir)
	if err != nil {
		t.Fatalf("NewFromDir: %v", err)
	}
	store, err := Open(dir, cipher)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	conn, err := store.CreateConnection(ConnectionInput{
		EnvID: "env_local",
		Type:  "mysql",
		Name:  "测试数仓",
		Config: ConnectionConfig{
			Host:     "127.0.0.1",
			Port:     3306,
			Username: "root",
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}

	created, err := store.CreateKBEntry(conn.ID, KBEntryInput{
		Category: "relation",
		Title:    "员工与企微关联",
		Content:  "sys_user.sys_user_id = wework_user.sys_user_id",
		Tags:     "sys_user, wework_user",
		Source:   "manual",
	})
	if err != nil {
		t.Fatalf("CreateKBEntry: %v", err)
	}

	list, err := store.ListKBEntries(conn.ID)
	if err != nil || len(list) != 1 || list[0].ID != created.ID {
		t.Fatalf("ListKBEntries unexpected: %v %+v", err, list)
	}

	updated, err := store.UpdateKBEntry(conn.ID, created.ID, KBEntryInput{
		Category: "sql_template",
		Title:    "员工与企微关联SQL",
		Content:  "SELECT * FROM wework_user",
		Tags:     "wework_user",
	})
	if err != nil || updated.Category != "sql_template" {
		t.Fatalf("UpdateKBEntry unexpected: %v %+v", err, updated)
	}

	if err := store.DeleteKBEntry(conn.ID, created.ID); err != nil {
		t.Fatalf("DeleteKBEntry: %v", err)
	}
	if cnt, err := store.CountKBEntries(conn.ID); err != nil || cnt != 0 {
		t.Fatalf("expected 0 KB entries after delete, got cnt=%d err=%v", cnt, err)
	}
}
