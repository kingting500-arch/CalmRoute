# syntax=docker/dockerfile:1.7

FROM postgres:15-alpine
ARG COSCLI_VERSION=v1.0.8
ARG TARGETARCH

RUN apk add --no-cache bash ca-certificates coreutils curl findutils tzdata \
    && case "${TARGETARCH}" in \
         amd64) coscli_sha="7165f2ae16c5f7ac495864c963ca574a76e04ec72680d7bc8a8eee3234d8cf91" ;; \
         arm64) coscli_sha="0404b4da5b1d0c230c7d7522cb3bbec2909e314ab998889a0aeb8dc6094a2d21" ;; \
         *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
       esac \
    && curl --fail --location --silent --show-error \
       "https://github.com/tencentyun/coscli/releases/download/${COSCLI_VERSION}/coscli-${COSCLI_VERSION}-linux-${TARGETARCH}" \
       --output /usr/local/bin/coscli \
    && echo "${coscli_sha}  /usr/local/bin/coscli" | sha256sum --check --strict \
    && chmod 0755 /usr/local/bin/coscli \
    && mkdir -p /backups /opt/backup \
    && chown -R postgres:postgres /backups /opt/backup

COPY --chown=postgres:postgres ops/backup/lib.sh ops/backup/backup.sh ops/backup/restore-verify.sh /opt/backup/
RUN chmod 0555 /opt/backup/*.sh

ENV HOME=/tmp/postgres
USER postgres
WORKDIR /backups
CMD ["/opt/backup/backup.sh"]
