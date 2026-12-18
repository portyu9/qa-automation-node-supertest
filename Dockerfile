FROM node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7

# Resolve authenticated security/point updates for already-installed Debian
# packages. Record exact candidates, reject downgrades/solver scope changes,
# and require matching installed inventory before the image can be scanned.
ARG NPM_BRACE_EXPANSION_VERSION=5.0.12
ARG NPM_UNDICI_VERSION=6.29.1

USER root
COPY scripts/refresh-debian-security.js /tmp/refresh-debian-security.js
RUN node /tmp/refresh-debian-security.js \
    && rm -f /tmp/refresh-debian-security.js \
    && rm -rf /var/lib/apt/lists/* /tmp/qa-debian-security
RUN npm install --global --ignore-scripts npm@11.21.0 --no-audit --no-fund \
    && test "$(npm --version)" = "11.21.0" \
    && mkdir -p /tmp/npm-security \
    && brace_tgz="$(npm pack --silent --pack-destination /tmp/npm-security "brace-expansion@${NPM_BRACE_EXPANSION_VERSION}")" \
    && undici_tgz="$(npm pack --silent --pack-destination /tmp/npm-security "undici@${NPM_UNDICI_VERSION}")" \
    && rm -rf /usr/local/lib/node_modules/npm/node_modules/brace-expansion /usr/local/lib/node_modules/npm/node_modules/undici \
    && mkdir -p /usr/local/lib/node_modules/npm/node_modules/brace-expansion /usr/local/lib/node_modules/npm/node_modules/undici \
    && tar -xzf "/tmp/npm-security/${brace_tgz}" -C /usr/local/lib/node_modules/npm/node_modules/brace-expansion --strip-components=1 \
    && tar -xzf "/tmp/npm-security/${undici_tgz}" -C /usr/local/lib/node_modules/npm/node_modules/undici --strip-components=1 \
    && rm -rf /tmp/npm-security \
    && test "$(node -p "require('/usr/local/lib/node_modules/npm/node_modules/brace-expansion/package.json').version")" = "${NPM_BRACE_EXPANSION_VERSION}" \
    && test "$(node -p "require('/usr/local/lib/node_modules/npm/node_modules/undici/package.json').version")" = "${NPM_UNDICI_VERSION}" \
    && node -e "require('/usr/local/lib/node_modules/npm/node_modules/brace-expansion')" \
    && node -e "require('/usr/local/lib/node_modules/npm/node_modules/undici')" \
    && test "$(npm --version)" = "11.21.0" \
    && npm cache clean --force

WORKDIR /usr/src/app
RUN chown node:node /usr/src/app

COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

# npm is a build-time tool only. npm 11 currently bundles vulnerable tar 7.x;
# a forced tar 8.x swap breaks npm ci, so ship no npm CLI in the runtime image.
# Preserve the complete offline Jest runner installed from the locked graph.
RUN test -f node_modules/jest/bin/jest.js \
    && rm -rf /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx \
    && test ! -e /usr/local/lib/node_modules/npm \
    && test ! -e /usr/local/bin/npm \
    && test ! -e /usr/local/bin/npx

COPY --chown=node:node . .

USER node

CMD ["node", "node_modules/jest/bin/jest.js", "--runInBand"]
