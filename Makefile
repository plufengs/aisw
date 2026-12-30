VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
PREFIX  ?= $(HOME)/.local
LDFLAGS := -s -w -X main.version=$(VERSION)
PLATFORMS := linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64

.PHONY: build test vet install dist clean

build:
	CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o bin/aisw ./cmd/aisw

test:
	go test ./...

vet:
	gofmt -l . | (! grep .) && go vet ./...

install: build
	install -d $(PREFIX)/bin && install -m 0755 bin/aisw $(PREFIX)/bin/aisw

dist:
	@for p in $(PLATFORMS); do \
	  os=$${p%/*}; arch=$${p#*/}; ext=; [ $$os = windows ] && ext=.exe; \
	  echo "building $$os/$$arch"; \
	  CGO_ENABLED=0 GOOS=$$os GOARCH=$$arch go build -trimpath -ldflags "$(LDFLAGS)" \
	    -o dist/aisw-$(VERSION)-$$os-$$arch$$ext ./cmd/aisw || exit 1; \
	done

clean:
	rm -rf bin dist
