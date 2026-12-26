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

func TestRefineReadOnlyDecision(t *testing.T) {
	base := CheckSQL("prod", true, "UPDATE t SET a = 1 WHERE id = 1")
	connOnly := RefineReadOnlyDecision(base, false, true, "腾讯云_数仓")
	if connOnly.Action != ActionBlock {
		t.Fatalf("expected block, got %+v", connOnly)
	}
	if connOnly.Reason == base.Reason || !containsString(connOnly.Reason, "当前连接「腾讯云_数仓」已开启连接级只读保护") || !containsString(connOnly.Reason, "连接中心") {
		t.Fatalf("expected connection-level readonly message, got %q", connOnly.Reason)
	}
	if containsString(connOnly.Reason, "顶栏解除只读锁") {
		t.Fatalf("should not mention top-bar env lock when envReadOnly is false, got %q", connOnly.Reason)
	}

	both := RefineReadOnlyDecision(base, true, true, "腾讯云_数仓")
	if !containsString(both.Reason, "顶栏解除只读锁") || !containsString(both.Reason, "连接级只读保护") {
		t.Fatalf("expected both env and connection hints, got %q", both.Reason)
	}

	envOnly := RefineReadOnlyDecision(base, true, false, "腾讯云_数仓")
	if envOnly.Reason != base.Reason {
		t.Fatalf("expected env-only reason unchanged, got %q", envOnly.Reason)
	}
}

func containsString(s, sub string) bool {
	return len(sub) == 0 || (len(s) >= len(sub) && indexOf(s, sub) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
