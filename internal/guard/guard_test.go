package guard

import "testing"

func TestCheckSQL(t *testing.T) {
	if d := CheckSQL("prod", true, "SELECT * FROM orders LIMIT 10"); d.Action != ActionAllow {
		t.Fatalf("expected SELECT allow on prod readonly, got %+v", d)
	}
	if d := CheckSQL("prod", true, "DELETE FROM orders WHERE id = 1"); d.Action != ActionBlock {
		t.Fatalf("expected DELETE blocked on readonly, got %+v", d)
	}
	if d := CheckSQL("dev", false, "DELETE FROM orders"); d.Action != ActionRequireConfirm || d.Risk != "dangerous" {
		t.Fatalf("expected DELETE without WHERE require_confirm dangerous, got %+v", d)
	}
	if d := CheckSQL("prod", false, "UPDATE orders SET status='PAID' WHERE id=1"); d.Action != ActionRequireConfirm {
		t.Fatalf("expected prod UPDATE require_confirm, got %+v", d)
	}
	if d := CheckSQL("dev", false, "UPDATE orders SET status='PAID' WHERE id=1"); d.Action != ActionAllow {
		t.Fatalf("expected dev UPDATE with WHERE allow, got %+v", d)
	}
}

func TestCheckRedis(t *testing.T) {
	if d := CheckRedis("prod", true, "GET"); d.Action != ActionAllow {
		t.Fatalf("expected GET allow, got %+v", d)
	}
	if d := CheckRedis("prod", true, "SET"); d.Action != ActionBlock {
		t.Fatalf("expected SET block on readonly, got %+v", d)
	}
	if d := CheckRedis("dev", false, "FLUSHALL"); d.Action != ActionRequireConfirm || d.Risk != "dangerous" {
		t.Fatalf("expected FLUSHALL require_confirm dangerous, got %+v", d)
	}
}

func TestCheckES(t *testing.T) {
	if d := CheckES("prod", true, "GET", "/_cluster/health"); d.Action != ActionAllow {
		t.Fatalf("expected GET cluster health allow, got %+v", d)
	}
	if d := CheckES("prod", true, "POST", "/orders-*/_search?pretty"); d.Action != ActionAllow {
		t.Fatalf("expected POST _search allow on readonly prod, got %+v", d)
	}
	if d := CheckES("prod", true, "POST", "/orders/_doc"); d.Action != ActionBlock {
		t.Fatalf("expected POST _doc blocked on readonly, got %+v", d)
	}
	if d := CheckES("dev", false, "DELETE", "/orders"); d.Action != ActionRequireConfirm || d.Risk != "dangerous" {
		t.Fatalf("expected DELETE index require_confirm dangerous, got %+v", d)
	}
	if d := CheckES("dev", false, "POST", "/orders/_delete_by_query"); d.Action != ActionRequireConfirm || d.Risk != "dangerous" {
		t.Fatalf("expected _delete_by_query require_confirm dangerous, got %+v", d)
	}
	if d := CheckES("prod", false, "PUT", "/orders/_doc/1"); d.Action != ActionRequireConfirm || d.Risk != "write" {
		t.Fatalf("expected prod write require_confirm, got %+v", d)
	}
	if d := CheckES("dev", false, "PUT", "/orders/_doc/1"); d.Action != ActionAllow {
		t.Fatalf("expected dev write allow, got %+v", d)
	}
}

func TestCheckMQ(t *testing.T) {
	if d := CheckMQ("prod", true, "生产消息", false); d.Action != ActionBlock {
		t.Fatalf("expected MQ write blocked on readonly, got %+v", d)
	}
	if d := CheckMQ("dev", false, "清空队列 orders", true); d.Action != ActionRequireConfirm || d.Risk != "dangerous" {
		t.Fatalf("expected dangerous MQ op require_confirm, got %+v", d)
	}
	if d := CheckMQ("prod", false, "发送消息", false); d.Action != ActionRequireConfirm || d.Risk != "write" {
		t.Fatalf("expected prod MQ write require_confirm, got %+v", d)
	}
	if d := CheckMQ("dev", false, "发送消息", false); d.Action != ActionAllow {
		t.Fatalf("expected dev MQ write allow, got %+v", d)
	}
}
