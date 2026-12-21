.PHONY: dev dev-backend dev-frontend build build-win mac-app clean test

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

build-win:
	cd web && pnpm build
	rm -rf internal/webui/dist
	cp -R web/dist internal/webui/dist
	touch internal/webui/dist/.gitkeep
	PATH="/opt/homebrew/bin:/usr/local/go/bin:$$PATH" CGO_ENABLED=0 GOOS=windows GOARCH=amd64 $(GO) build -ldflags="-H=windowsgui -s -w" -o bin/devdock-windows-amd64.exe ./cmd/devdock

mac-app:
	chmod +x scripts/build-mac.sh
	./scripts/build-mac.sh

test:
	PATH="/opt/homebrew/bin:/usr/local/go/bin:$$PATH" $(GO) test ./...

clean:
	rm -rf bin internal/webui/dist web/dist
