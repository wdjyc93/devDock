.PHONY: dev dev-backend dev-frontend build clean test

GO := $(shell PATH="/opt/homebrew/bin:/usr/local/go/bin:$$PATH" which go)

dev-backend:
	PATH="/opt/homebrew/bin:/usr/local/go/bin:$$PATH" $(GO) run ./cmd/devdock --dev --port 19820

dev-frontend:
	cd web && pnpm dev

build:
	cd web && pnpm build
	rm -rf internal/webui/dist
	cp -R web/dist internal/webui/dist
	PATH="/opt/homebrew/bin:/usr/local/go/bin:$$PATH" $(GO) build -o bin/devdock ./cmd/devdock

test:
	PATH="/opt/homebrew/bin:/usr/local/go/bin:$$PATH" $(GO) test ./...

clean:
	rm -rf bin internal/webui/dist web/dist
