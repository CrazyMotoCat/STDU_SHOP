# Isolated test image only. No database URL, source mount or external scanner.
FROM golang:1.25.4-alpine@sha256:d3f0cf7723f3429e3f9ed846243970b20a2de7bae6a5b66fc5914e228d831bbb AS probe
WORKDIR /probe
COPY infra/isolated-clam/probe/ .
RUN go test ./... && CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w -buildid=" -o /resource-probe .

# Official 1.4 LTS base image, immutable linux/amd64 platform manifest.
FROM clamav/clamav:1.4.7_base@sha256:60b77d347ca2f9d6a828fd18ebf4fdb87b67f2d95c34bc55ac8cdab27315ff4d
COPY --from=probe /resource-probe /opt/m46/resource-probe
COPY infra/isolated-clam/probe/clamd.conf /etc/clamav/clamd.conf
COPY infra/isolated-clam/freshclam.conf /etc/clamav/freshclam.conf
COPY infra/isolated-clam/serve.sh /opt/m46/serve.sh
USER clamav
ENTRYPOINT ["/sbin/tini","-g","--","/bin/sh","/opt/m46/serve.sh"]
