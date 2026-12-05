# Minimal isolated Lean 4 clean-room runner for cLEANsheet v2.
# Published as a public package on ghcr.io/anrgusc/cleansheet-sandbox:v2 ($0 storage/bandwidth).
#
# Security invariants:
#   - Untrusted repo builds ALWAYS run with:
#       --network=none --user 65534:65534 --cap-drop=ALL
#       --security-opt=no-new-privileges:true --read-only
#       --tmpfs /work:rw,size=4g,mode=1777 --tmpfs /tmp:rw,size=2g,mode=1777
#   - Toolchains (/opt/elan) and pre-fetched dependencies (/src/packages) are mounted :ro.
#   - Build scratch space lives solely inside ephemeral /work (destroyed on --rm).
FROM debian:bookworm-slim

LABEL org.opencontainers.image.source="https://github.com/ANRGUSC/cLEANsheet" \
      org.opencontainers.image.description="cLEANsheet v2 minimal offline Lean 4 clean-room verification sandbox" \
      org.opencontainers.image.licenses="BSD-3-Clause"

ENV DEBIAN_FRONTEND=noninteractive \
    ELAN_HOME=/opt/elan \
    HOME=/tmp \
    LC_ALL=C.UTF-8 \
    LANG=C.UTF-8

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      git \
      libgmp10 \
      python3 \
      tar \
      xz-utils \
      zstd \
    && rm -rf /var/lib/apt/lists/*

# Install elan binary into /opt/elan-bin (separate from bind-mounted /opt/elan toolchain store
# so /opt/elan can be mounted read-only from the host cache without hiding elan itself).
RUN mkdir -p /opt/elan-bootstrap /opt/elan /work /src/repo /src/packages \
    && curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh \
         | ELAN_HOME=/opt/elan-bootstrap sh -s -- -y --default-toolchain none --no-modify-path \
    && mv /opt/elan-bootstrap/bin /opt/elan-bin \
    && rm -rf /opt/elan-bootstrap \
    && chmod -R a+rX /opt/elan-bin /opt/elan \
    && chown 65534:65534 /work

ENV PATH=/opt/elan-bin:/opt/elan/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

COPY check_axioms.lean /opt/sandbox/check_axioms.lean
COPY container_entry.py /opt/sandbox/container_entry.py
COPY verify_exports.py /opt/sandbox/verify_exports.py
COPY reading_packet.py /opt/sandbox/reading_packet.py
COPY review_sources.py /opt/sandbox/review_sources.py
RUN chmod -R a+rX /opt/sandbox

WORKDIR /work
ENTRYPOINT ["python3", "/opt/sandbox/container_entry.py"]
