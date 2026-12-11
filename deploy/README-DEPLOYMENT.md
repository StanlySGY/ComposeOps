# ComposeOps 生产部署指南

本文档介绍如何在生产环境中以 systemd 服务方式运行 ComposeOps。

## 快速安装（systemd）

### 1. 创建数据目录

```bash
sudo mkdir -p /var/lib/composeops
sudo chown sgy:sgy /var/lib/composeops
```

### 2. 安装 systemd service

```bash
# 复制 service 文件
sudo cp deploy/composeops.service /etc/systemd/system/

# 根据实际路径修改配置（如需）
sudo nano /etc/systemd/system/composeops.service
```

**需要修改的配置项**：
- `User` / `Group`: 运行服务的用户
- `WorkingDirectory`: ComposeOps 代码目录
- `DB_PATH`: 数据库文件路径
- `ReadWritePaths`: 允许写入的路径

### 3. 启用并启动服务

```bash
# 重载 systemd 配置
sudo systemctl daemon-reload

# 启用开机自启
sudo systemctl enable composeops

# 启动服务
sudo systemctl start composeops

# 查看状态
sudo systemctl status composeops

# 查看日志
sudo journalctl -u composeops -f
```

## 环境变量配置

### 必需变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `PORT` | 监听端口 | `3001` |
| `HOST` | 绑定地址 | `0.0.0.0` |
| `DB_PATH` | SQLite 数据库路径 | `./data/composeops.db` |
| `SERVE_FRONTEND` | 是否提供前端静态文件 | `1` |

### 可选变量

| 变量 | 说明 |
|------|------|
| `ENABLE_SHELL` | 启用 Web Shell (`1`=启用) |
| `NODE_ENV` | Node.js 环境 (`production`/`development`) |
| `COMPOSEOPS_DB_ENCRYPTION_KEY_FILE` | 数据库加密密钥文件路径 |
| `COMPOSEOPS_HTTP_PROXY` | HTTP 代理地址 |
| `COMPOSEOPS_HTTPS_PROXY` | HTTPS 代理地址 |

### 在 systemd 中设置环境变量

编辑 `/etc/systemd/system/composeops.service`，在 `[Service]` 段添加：

```ini
Environment="MY_VAR=value"
EnvironmentFile=/etc/composeops/config.env
```

## Docker Compose 部署（推荐）

对于大多数用户，推荐使用 Docker Compose 部署：

```bash
cd /opt/composeops
curl -fsSL https://github.com/StanlySGY/ComposeOps/releases/latest/download/compose.yml -o docker-compose.yml
docker compose pull && docker compose up -d
```

详见 [README.md](../README.md#快速开始)。

## 故障排查

### 服务无法启动

1. **检查日志**：
   ```bash
   sudo journalctl -u composeops -n 50
   ```

2. **检查端口占用**：
   ```bash
   sudo ss -tlnp | grep 3001
   ```

3. **检查文件权限**：
   ```bash
   ls -la /var/lib/composeops/
   ls -la /home/sgy/workspace/ComposeOps/
   ```

4. **手动测试启动**：
   ```bash
   cd /home/sgy/workspace/ComposeOps
   SERVE_FRONTEND=1 PORT=3001 DB_PATH=/var/lib/composeops/test.db node backend/src/index.js
   ```

### 数据库问题

如果数据库损坏或需要重置：

```bash
# 停止服务
sudo systemctl stop composeops

# 备份旧数据库
sudo mv /var/lib/composeops/composeops.db /var/lib/composeops/composeops.db.backup

# 启动服务（会自动创建新数据库）
sudo systemctl start composeops
```

### 权限问题

确保运行用户有足够权限：

```bash
# 添加用户到 docker 组
sudo usermod -aG docker sgy

# 重启服务
sudo systemctl restart composeops
```

## 安全建议

1. **不要以 root 运行**：创建专用用户 `composeops`
2. **限制网络访问**：使用防火墙只允许信任的 IP
3. **启用 HTTPS**：通过反向代理（Caddy/Nginx）提供 TLS
4. **定期备份**：使用系统级备份工具保护数据库
5. **监控日志**：配置日志轮转和告警

## 升级流程

```bash
# 1. 停止服务
sudo systemctl stop composeops

# 2. 备份数据库
sudo cp /var/lib/composeops/composeops.db /var/backups/composeops-$(date +%Y%m%d).db

# 3. 更新代码
cd /home/sgy/workspace/ComposeOps
git pull origin main
npm install

# 4. 启动服务
sudo systemctl start composeops

# 5. 验证
curl http://127.0.0.1:3001/health
```

## 卸载

```bash
# 停止并禁用服务
sudo systemctl stop composeops
sudo systemctl disable composeops

# 删除 service 文件
sudo rm /etc/systemd/system/composeops.service
sudo systemctl daemon-reload

# 删除数据（可选）
sudo rm -rf /var/lib/composeops
```