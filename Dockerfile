FROM node:24.22.3-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4

ARG GZIP_VERSION=1.13-1+deb13u1
# Debian 13 security floors from exact Trivy evidence. Refreshed digest images
# may contain newer OpenSSL packages: never downgrade them to obsolete pins.
# Keep HIGH/CRITICAL scanner veto and exact other package contracts.
ARG APT_VERSION=3.0.4
ARG LIBAPT_VERSION=3.0.4
ARG ZLIB_VERSION=1:1.3.dfsg+really1.3.1-1+deb13u1
ARG LIBZSTD_VERSION=1.5.7+dfsg-1+deb13u1
ARG PCRE2_VERSION=10.46-1~deb13u3
ARG SQLITE3_VERSION=3.46.1-7+deb13u2
# OpenSSL security version floors, not unconditional downgrade targets.
ARG LIBSSL_VERSION=3.5.7-1~deb13u3
ARG OPENSSL_LEGACY_VERSION=3.5.7-1~deb13u3
ARG PERL_BASE_VERSION=5.40.1-6+deb13u1
ARG NPM_BRACE_EXPANSION_VERSION=5.0.12
ARG NPM_UNDICI_VERSION=6.29.1
# npm 11 still bundles vulnerable node-tar 7.x; pin a patched compatible 8.x release.
ARG NPM_TAR_VERSION=8.0.5

USER root
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      "gzip=${GZIP_VERSION}" \
      "apt=${APT_VERSION}" \
      "libapt-pkg7.0=${LIBAPT_VERSION}" \
      "zlib1g=${ZLIB_VERSION}" \
      "libzstd1=${LIBZSTD_VERSION}" \
      "libpcre2-8-0=${PCRE2_VERSION}" \
      "libsqlite3-0=${SQLITE3_VERSION}" \
      "libssl3t64" \
      "openssl-provider-legacy" \
      "perl-base=${PERL_BASE_VERSION}"; \
    test "$(dpkg-query -W -f='${Version}' gzip)" = "${GZIP_VERSION}"; \
    test "$(dpkg-query -W -f='${Version}' apt)" = "${APT_VERSION}"; \
    test "$(dpkg-query -W -f='${Version}' libapt-pkg7.0)" = "${LIBAPT_VERSION}"; \
    test "$(dpkg-query -W -f='${Version}' zlib1g)" = "${ZLIB_VERSION}"; \
    test "$(dpkg-query -W -f='${Version}' libzstd1)" = "${LIBZSTD_VERSION}"; \
    test "$(dpkg-query -W -f='${Version}' libpcre2-8-0)" = "${PCRE2_VERSION}"; \
    test "$(dpkg-query -W -f='${Version}' libsqlite3-0)" = "${SQLITE3_VERSION}"; \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libssl3t64)" ge "${LIBSSL_VERSION}"; \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' openssl-provider-legacy)" ge "${OPENSSL_LEGACY_VERSION}"; \
    test "$(dpkg-query -W -f='${Version}' perl-base)" = "${PERL_BASE_VERSION}"; \
    test "$(dpkg-query -W -f='${Version}' libssl3t64)" = "$(dpkg-query -W -f='${Version}' openssl-provider-legacy)"; \
    rm -rf /var/lib/apt/lists/*
RUN npm install --global --ignore-scripts npm@11.21.0 --no-audit --no-fund \
    && test "$(npm --version)" = "11.21.0" \
    && mkdir -p /tmp/npm-security \
    && brace_tgz="$(npm pack --silent --pack-destination /tmp/npm-security "brace-expansion@${NPM_BRACE_EXPANSION_VERSION}")" \
    && undici_tgz="$(npm pack --silent --pack-destination /tmp/npm-security "undici@${NPM_UNDICI_VERSION}")" \
    && tar_tgz="$(npm pack --silent --pack-destination /tmp/npm-security "tar@${NPM_TAR_VERSION}")" \
    && rm -rf /usr/local/lib/node_modules/npm/node_modules/brace-expansion /usr/local/lib/node_modules/npm/node_modules/undici /usr/local/lib/node_modules/npm/node_modules/tar \
    && mkdir -p /usr/local/lib/node_modules/npm/node_modules/brace-expansion /usr/local/lib/node_modules/npm/node_modules/undici /usr/local/lib/node_modules/npm/node_modules/tar \
    && tar -xzf "/tmp/npm-security/${brace_tgz}" -C /usr/local/lib/node_modules/npm/node_modules/brace-expansion --strip-components=1 \
    && tar -xzf "/tmp/npm-security/${undici_tgz}" -C /usr/local/lib/node_modules/npm/node_modules/undici --strip-components=1 \
    && tar -xzf "/tmp/npm-security/${tar_tgz}" -C /usr/local/lib/node_modules/npm/node_modules/tar --strip-components=1 \
    && rm -rf /tmp/npm-security \
    && test "$(node -p "require('/usr/local/lib/node_modules/npm/node_modules/brace-expansion/package.json').version")" = "${NPM_BRACE_EXPANSION_VERSION}" \
    && test "$(node -p "require('/usr/local/lib/node_modules/npm/node_modules/undici/package.json').version")" = "${NPM_UNDICI_VERSION}" \
    && test "$(node -p "require('/usr/local/lib/node_modules/npm/node_modules/tar/package.json').version")" = "${NPM_TAR_VERSION}" \
    && node -e "require('/usr/local/lib/node_modules/npm/node_modules/brace-expansion')" \
    && node -e "require('/usr/local/lib/node_modules/npm/node_modules/undici')" \
    && node -e "const tar = require('/usr/local/lib/node_modules/npm/node_modules/tar'); if (typeof tar.x !== 'function' || typeof tar.c !== 'function') process.exit(1)" \
    && test "$(npm --version)" = "11.21.0" \
    && npm cache clean --force

WORKDIR /usr/src/app
RUN chown node:node /usr/src/app

COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY --chown=node:node . .

USER node

CMD ["npm", "test"]
