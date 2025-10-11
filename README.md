# Proxmox Web Client - Automated Docker Deployment

A fully automated, production-ready Docker-based Proxmox VE management interface with NoVNC console support, auto-stop scheduling, and automatic SSL certificate management.

## Features

- ✅ **Fully Automated Setup** - One command deployment
- ✅ **Auto SSL/TLS** - Automatic certificate generation and renewal
- ✅ **NoVNC Console** - Integrated VM/LXC console access
- ✅ **Auto-Stop Scheduling** - Schedule VM shutdowns with database persistence
- ✅ **Multi-Architecture** - Supports amd64, arm64, arm/v7
- ✅ **Zero Dependencies** - Everything runs in containers
- ✅ **Health Monitoring** - Built-in health checks for all services
- ✅ **Production Ready** - Optimized for production use

## Architecture

```
┌─────────────────────────────────────────────────┐
│  Nginx (SSL/TLS + Reverse Proxy)                │
│  - Auto SSL certificate management              │
│  - Proxmox API proxy                            │
│  - Static file serving                          │
└──────────────┬──────────────────────────────────┘
               │
    ┌──────────┴──────────┐
    │                     │
┌───▼─────────┐    ┌─────▼──────────┐
│  Frontend   │    │  Backend API   │
│  React +    │    │  Node.js       │
│  TypeScript │    │  Express       │
│  NoVNC      │    │  Auto-stop     │
└─────────────┘    └────────┬───────┘
                            │
                    ┌───────▼────────┐
                    │  PostgreSQL    │
                    │  Database      │
                    └────────────────┘
```

## Quick Start

### Prerequisites

- Docker 20.10+ and Docker Compose v2+
- Internet connection (for initial setup)

### Deployment

1. **Clone and enter directory:**
```bash
cd proxmox-web-docker
```

2. **Configure environment:**
```bash
cp .env.example .env
# Edit .env with your settings
nano .env
```

3. **Deploy (automated):**
```bash
./deploy.sh
```

That's it! The script will:
- Build all Docker images from scratch
- Generate SSL certificates
- Setup database
- Start all services
- Run health checks
- Display access URLs

## Configuration

Edit `.env` file:

```env
# Proxmox Server
PROXMOX_HOST=pveh.tech247.in
PROXMOX_PORT=443

# Application
APP_PORT=443
APP_HTTP_PORT=80

# Database
POSTGRES_PASSWORD=your-secure-password

# SSL/TLS
SSL_MODE=selfsigned  # or 'letsencrypt'
SSL_EMAIL=your@email.com
SSL_DOMAIN=localhost
```

## Usage

### Access the Application

- **HTTPS**: `https://localhost` (or your domain)
- **HTTP**: `http://localhost` (redirects to HTTPS)

### Login Credentials

Use your Proxmox credentials:
- Server: (configured in .env)
- Username: root
- Password: your-proxmox-password
- Realm: PAM

### Auto-Stop Scheduling

1. Navigate to a running VM
2. Click "Auto-stop in" dropdown
3. Select time period (15m, 30m, 1h, 2h, 4h)
4. VM will automatically shutdown after the specified time

## Management Commands

```bash
# View logs
./logs.sh [service]

# Rebuild from scratch
./rebuild.sh

# Stop all services
./stop.sh

# Start all services
./start.sh

# View service status
./status.sh

# Access database
./db-shell.sh
```

## Testing

Run automated tests:
```bash
./test.sh
```

Tests include:
- Frontend build verification
- Backend API endpoints
- Database connectivity
- SSL certificate validation
- Nginx configuration
- NoVNC integration

## Troubleshooting

### Services won't start

```bash
# Check logs
docker compose logs

# Rebuild without cache
docker compose build --no-cache
docker compose up -d
```

### SSL certificate issues

```bash
# Regenerate certificates
./scripts/generate-ssl.sh
docker compose restart nginx
```

### Database connection errors

```bash
# Reset database
docker compose down -v
docker compose up -d
```

## Architecture Details

### Services

1. **nginx** - Reverse proxy with SSL termination
2. **frontend** - React SPA with NoVNC
3. **backend** - Express API for auto-stop scheduling
4. **postgres** - Database for persistent storage

### Ports

- 443 - HTTPS (main application)
- 80 - HTTP (redirects to HTTPS)
- 5432 - PostgreSQL (internal only)
- 3000 - Backend API (internal only)

### Volumes

- `postgres-data` - Database persistence
- `ssl-certs` - SSL certificates
- `nginx-logs` - Access and error logs

## Security

- All services run as non-root users
- SSL/TLS encryption enforced
- CORS properly configured
- CSP headers enabled
- Database credentials from environment
- No exposed internal ports

## Development

### Local development mode

```bash
# Start in development mode
docker compose -f docker-compose.yml -f docker-compose.dev.yml up
```

### Hot reload enabled for:
- Frontend (Vite HMR)
- Backend (nodemon)

## License

MIT License - see LICENSE file

## Support

For issues and questions:
- GitHub Issues: [repository]/issues
- Documentation: [repository]/wiki

