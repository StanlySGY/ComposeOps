# syntax=docker/dockerfile:1

# npm workspaces:根 lockfile 描述全部 workspace,各阶段用 -w 只装所需依赖。
# COPY 根清单 + 两个 workspace 清单,保证 npm ci 的同步校验完整可用。

# ---------- Stage 1: build the Vue frontend ----------
FROM node:22-bookworm-slim AS frontend-build

WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
ARG NPM_REGISTRY="https://registry.npmmirror.com"
RUN npm config set registry "$NPM_REGISTRY" \
 && npm config set replace-registry-host registry.npmmirror.com \
 && npm config set fetch-timeout 300000 \
 && npm config set fetch-retries 5 \
 && npm ci --workspace frontend --no-audit --no-fund
COPY frontend/ ./frontend/
# Output: /app/frontend/dist (hash-history SPA, no server rewrites needed)
RUN npm run build --workspace frontend


# ---------- Stage 2: install backend deps ----------
# 默认数据库适配器使用 Node 22 内置 node:sqlite；可选静态加密依赖
# better-sqlite3-multiple-ciphers 含原生 addon，因此仅在这个临时构建阶段安装编译工具链。
# 运行时镜像只复制 node_modules 和应用文件，不包含编译工具链。
FROM node:22-bookworm-slim AS backend-build

WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json

# Seed the CA bundle from the already pinned official Docker CLI image so HTTPS apt works in slim.
COPY --from=docker:cli /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
ARG APT_MIRROR="mirrors.tuna.tsinghua.edu.cn"
ARG NPM_REGISTRY="https://registry.npmmirror.com"
# The official Node image already ships matching headers in /usr/local/include/node;
# reuse them for node-gyp instead of depending on a second nodejs.org download.
RUN if [ -n "$APT_MIRROR" ]; then \
      sed -i "s|deb.debian.org|$APT_MIRROR|g; s|http://$APT_MIRROR|https://$APT_MIRROR|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
 && apt-get update -o Acquire::Retries=5 -o Acquire::https::Timeout=30 \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && npm config set registry "$NPM_REGISTRY" \
 && npm config set replace-registry-host registry.npmmirror.com \
 && npm config set fetch-timeout 300000 \
 && npm config set fetch-retries 5 \
 && npm_config_nodedir=/usr/local npm ci --workspace backend --no-audit --no-fund \
 && mkdir -p backend/node_modules \
 && rm -rf /var/lib/apt/lists/*

# ---------- Stage 3: runtime ----------
# Node 22 base (matches local dev v22) + docker CLI + compose plugin
# (compose route spawns `docker compose` as a child process).
FROM node:22-bookworm-slim AS runtime

# docker CLI + compose 插件直接取自官方 docker:cli 镜像。
# 这样 runtime 阶段完全不需要 apt 装 docker-ce-cli —— 也就不会再去访问
# download.docker.com 的 GPG key 和 docker.list 仓库(那是原方案里最容易超时的一步)。
# docker:cli 是 alpine 静态二进制,拷进 debian 基础镜像可直接运行(已验证)。
COPY --from=docker:cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker:cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=docker:cli /usr/local/libexec/docker/cli-plugins/docker-buildx /usr/local/libexec/docker/cli-plugins/docker-buildx
COPY --from=docker:cli /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt

# 这一层仍需 apt,但只装 git / ssh / curl,体量远小于 docker-ce-cli+compose-plugin。
#   - ca-certificates:git 走 https 克隆、curl 访问外部都要它
#   - git / openssh-client:GitOps 仓库同步在执行 `git clone/pull`
#     (backend/src/services/gitops.js),SSH 私钥方式还要 `ssh -i`。
#     此前镜像里两者都缺失,GitOps 在容器内直接 ENOENT。
ARG APT_MIRROR="mirrors.tuna.tsinghua.edu.cn"
RUN if [ -n "$APT_MIRROR" ]; then \
      sed -i "s|deb.debian.org|$APT_MIRROR|g; s|http://$APT_MIRROR|https://$APT_MIRROR|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
 && apt-get update -o Acquire::Retries=5 -o Acquire::https::Timeout=30 \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg git openssh-client \
 && rm -rf /var/lib/apt/lists/* \
 # 构建期断言:任何一项缺失都让构建当场失败,而不是运行到用户点按钮时才报错。
 && docker --version \
 && docker compose version \
 && git --version \
 && ssh -V \
 && tar --version

WORKDIR /app/backend

# npm 可将依赖提升到根或保留在 workspace，两处都必须进入镜像。
COPY --from=backend-build /app/node_modules /app/node_modules
COPY backend/ ./
COPY --from=backend-build /app/backend/node_modules /app/backend/node_modules
ARG COMPOSEOPS_BUILD_REVISION
RUN if [ -n "$COMPOSEOPS_BUILD_REVISION" ]; then \
      printf '%s\n' "$COMPOSEOPS_BUILD_REVISION" | grep -Exq '[0-9a-f]{40}' && \
      printf '%s\n' "$COMPOSEOPS_BUILD_REVISION" > build-revision; \
    fi

# Built frontend, placed so index.js staticRoot (backend/src/../../frontend/dist) resolves
COPY --from=frontend-build /app/frontend/dist /app/frontend/dist

# SQLite lives here by default (DB_PATH = backend/src/lib/../../data/opsdash.db).
# Persist this dir via a volume in docker-compose.yml to keep AI config + history.
RUN mkdir -p /app/backend/data

ENV NODE_ENV=production \
    PORT=3001 \
    HOST=0.0.0.0 \
    LOG_LEVEL=info \
    SERVE_FRONTEND=1

EXPOSE 3001

# No API keys in env — AI config is entered via the Settings UI and stored in SQLite.
CMD ["node", "src/index.js"]
