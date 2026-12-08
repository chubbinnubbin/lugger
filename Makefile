VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT  ?= $(shell git rev-parse --short HEAD 2>/dev/null)
BUILT   ?= $(shell date -u +%Y-%m-%dT%H:%MZ)

# The page first (it is embedded in the binary), then the binary.
web:
	cd web && npm ci --ignore-scripts && npm run check && npm run build

build: web
	CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$(VERSION) -X main.commit=$(COMMIT) -X main.built=$(BUILT)" -o bin/lugger ./cmd/lugger

test:
	go vet ./...
	go test -race -count=1 ./...

# Local run: signed in as "dev", no proxy needed.
dev: build
	LUGGER_DEV_USER=dev LUGGER_LISTEN=127.0.0.1:8099 LUGGER_DATA_DIR=./dev-data ./bin/lugger

image:
	docker build -f Containerfile --build-arg VERSION=$(VERSION) --build-arg COMMIT=$(COMMIT) --build-arg BUILT=$(BUILT) -t lugger:$(VERSION) .

.PHONY: web build test dev image
