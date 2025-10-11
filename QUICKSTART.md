# Quick Start Guide

## Prerequisites

- Docker 20.10+ 
- Docker Compose v2+
- 4GB RAM minimum
- 10GB disk space

## Quick Deploy (5 Minutes)

```bash
# 1. Navigate to project
cd proxmox-web-docker

# 2. Configure (copy and edit)
cp .env.example .env
nano .env  # Edit PROXMOX_HOST, PROXMOX_PORT, POSTGRES_PASSWORD

# 3. Deploy everything
./deploy.sh

# 4. Access application
open https://localhost
```

That's it! The script will:
- ✓ Build all images from scratch
- ✓ Generate SSL certificates
- ✓ Initialize database
- ✓ Start all services
- ✓ Run health checks

## Configuration

Edit `.env` file:

```bash
# Required Settings
PROXMOX_HOST=pveh.tech247.in  # Your Proxmox server
PROXMOX_PORT=443               # Usually 8006 or 443
POSTGRES_PASSWORD=YourSecurePassword123!

# Optional Settings
APP_PORT=443                   # HTTPS port (default: 443)
APP_HTTP_PORT=80               # HTTP port (default: 80)
SSL_MODE=selfsigned            # or 'letsencrypt' (future)
```

## Testing with Provided Credentials

```
Server: pveh.tech247.in
Port: 443
TLS Verify: Yes
Username: root
Password: Bappa$79797979
Realm: PAM
```

## Management Commands

```bash
./logs.sh          # View all logs
./logs.sh backend  # View specific service logs
./status.sh        # Check service health
./stop.sh          # Stop all services
./start.sh         # Start all services
./restart.sh       # Restart all services
./rebuild.sh       # Rebuild from scratch
./db-shell.sh      # Access database shell
```

## Troubleshooting

### Containers won't start
```bash
./stop.sh
docker system prune -a
./deploy.sh
```

### SSL certificate errors
```bash
docker compose --profile setup run --rm certbot
docker compose restart nginx
```

### Database issues
```bash
docker compose down -v  # WARNING: Deletes database!
./deploy.sh
```

### View detailed logs
```bash
docker compose logs postgres
docker compose logs backend
docker compose logs frontend
docker compose logs nginx
```

## Architecture

```
Port 443 (HTTPS) → Nginx → {
  /           → Frontend (React)
  /api/*      → Backend (Express)
  /api2/*     → Proxmox API (Proxy)
  /__console__ → Proxmox Console (NoVNC)
}

Backend → PostgreSQL (Auto-stop schedules)
```

## Features

- ✅ **Zero Configuration** - Works out of the box
- ✅ **Auto SSL** - Self-signed certs generated automatically
- ✅ **NoVNC Console** - Integrated VM/LXC console
- ✅ **Auto-Stop** - Schedule VM shutdowns
- ✅ **Health Monitoring** - Built-in health checks
- ✅ **Persistent Storage** - Database survives restarts
- ✅ **Secure** - HTTPS enforced, non-root containers

## Verification Checklist

After deployment, verify:

```bash
# 1. All containers running
docker compose ps

# 2. All services healthy
./status.sh

# 3. Can access application
curl -k https://localhost/health

# 4. Can reach backend
curl http://localhost:3000/health

# 5. Database responding
docker compose exec postgres pg_isready
```

## Default Ports

- **443** - HTTPS (Application)
- **80** - HTTP (Redirects to HTTPS)
- **3000** - Backend API (Internal only)
- **5432** - PostgreSQL (Internal only)

## Docker Volumes

- `proxmox-postgres-data` - Database storage
- `proxmox-ssl-certs` - SSL certificates
- `proxmox-nginx-logs` - Nginx access/error logs

## Security Notes

1. Change default passwords in `.env`
2. Self-signed certs show browser warnings (normal)
3. For production, use Let's Encrypt
4. All services run as non-root
5. Database is not exposed externally

## Next Steps

1. ✅ Deploy application: `./deploy.sh`
2. ✅ Access: https://localhost
3. ✅ Login with Proxmox credentials
4. ✅ Test NoVNC console
5. ✅ Test auto-stop scheduling
6. ✅ Review logs: `./logs.sh`
7. ✅ Customize: Edit `.env`

## Support

- Check logs: `./logs.sh [service]`
- Health status: `./status.sh`
- Rebuild: `./rebuild.sh`
- Documentation: README.md

---

**Ready to deploy?** Just run: `./deploy.sh`

