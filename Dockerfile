# Lugger container image. Build: docker build --build-arg VERSION=0.2.0 -t lugger:0.2.0 .
# 1) the page (Vite) → 2) one static Go binary with the page embedded → 3) a tiny non-root image.
ARG GO_VERSION=1.27

# The page and the binary build on the builder's own platform; Go cross-compiles for the target.
FROM --platform=$BUILDPLATFORM docker.io/library/node:24-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY web/ ./
RUN npm run check && npm run build

FROM --platform=$BUILDPLATFORM docker.io/library/golang:${GO_VERSION} AS build
ARG TARGETOS=linux
ARG TARGETARCH=amd64
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY cmd ./cmd
COPY internal ./internal
COPY --from=web /src/internal/web/dist ./internal/web/dist
ARG VERSION=dev
ARG COMMIT=
ARG BUILT=
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} GOFLAGS=-trimpath go build \
      -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.built=${BUILT}" \
      -o /out/lugger ./cmd/lugger \
 && mkdir -p /out/data

FROM registry.access.redhat.com/ubi9/ubi-micro:latest
ARG VERSION=dev
LABEL org.opencontainers.image.title="Lugger" \
      org.opencontainers.image.description="End-to-end encrypted clipboard, code snippets, notes and files between your computers" \
      org.opencontainers.image.source="https://github.com/chubbinnubbin/lugger" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="MIT"
COPY --from=build /out/lugger /usr/local/bin/lugger
COPY --from=build --chown=65532:65532 /out/data /data
USER 65532:65532
ENV LUGGER_LISTEN=:8080 LUGGER_DATA_DIR=/data
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["/usr/local/bin/lugger", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/lugger"]
CMD ["serve"]
