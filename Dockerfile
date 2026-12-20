# syntax=docker/dockerfile:1
# Valmu Docker image (T-018, spec § 3.2, § 12.7): the Linux package on a minimal Debian. No Node.js
# is installed in the image; the package brings its own runtime. Non-root user, data volume /data.
#
# Build after `npm run package -- --target linux-x64`, from the repository root:
#   docker build --build-arg VERSION=<version> -t valmu:<version> .
# Test: npm run test:package -- --docker valmu:<version>   (Linux host)
#
# Until the app has its own login (v0.2, VALMU_AUTH=password), the server binds to 127.0.0.1 inside
# the container (D-023), so it is reachable only with `--network host` or from inside the container.
# Deployments pin the exact version tag, never `latest` (spec § 12.7).
FROM debian:bookworm-slim

ARG VERSION
ARG TARGET=linux-x64
RUN test -n "${VERSION}" || (echo "build with --build-arg VERSION=<version>" >&2; exit 1)

RUN groupadd --system --gid 10001 valmu \
 && useradd --system --uid 10001 --gid valmu --home-dir /data --no-create-home --shell /usr/sbin/nologin valmu \
 && mkdir /data \
 && chown valmu:valmu /data

# The package folder, owned by root and read-only for the app user.
COPY dist/package/valmu-${VERSION}-${TARGET}/ /opt/valmu/

ENV VALMU_DATA_DIR=/data \
    VALMU_PORT=4870 \
    VALMU_BIND=127.0.0.1 \
    VALMU_BROWSER_OPENER=log

LABEL org.opencontainers.image.title="valmu" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.description="Valmu work management, self-contained Linux package"

VOLUME ["/data"]
USER valmu:valmu
WORKDIR /data
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD ["/opt/valmu/runtime/node", "-e", "fetch('http://127.0.0.1:'+(process.env.VALMU_PORT||4870)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["/opt/valmu/start.sh"]
