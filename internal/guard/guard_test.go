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
