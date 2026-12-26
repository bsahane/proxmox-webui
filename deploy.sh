#!/bin/bash
set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}=========================================${NC}"
echo -e "${BLUE}Proxmox Web Client - Automated Deployment${NC}"
echo -e "${BLUE}=========================================${NC}"
echo ""

# Check if Docker is installed
if ! command -v docker &> /dev/null; then
    echo -e "${RED}Error: Docker is not installed${NC}"
    echo "Please install Docker first: https://docs.docker.com/get-docker/"
    exit 1
fi

# Check if Docker Compose is installed
if ! docker compose version &> /dev/null; then
    echo -e "${RED}Error: Docker Compose v2 is not installed${NC}"
    echo "Please install Docker Compose v2"
    exit 1
fi

echo -e "${GREEN}✓ Docker and Docker Compose are installed${NC}"
echo ""

# Check if .env file exists
if [ ! -f ".env" ]; then
    echo -e "${YELLOW}⚠ .env file not found. Creating from .env.example...${NC}"
    if [ -f ".env.example" ]; then
        cp .env.example .env
        echo -e "${GREEN}✓ Created .env file${NC}"
        echo -e "${YELLOW}Please edit .env file with your configuration before continuing${NC}"
        echo ""
        echo "Required settings:"
        echo "  - POSTGRES_PASSWORD"
        echo ""
        read -p "Press Enter when ready to continue..."
    else
        echo -e "${RED}Error: .env.example not found${NC}"
        exit 1
    fi
fi

# Load environment variables
source .env

echo -e "${BLUE}Configuration:${NC}"
echo "  Proxmox: ${PROXMOX_HOST:-not set, finish setup on the sign-in page}"
echo "  HTTP Port: ${APP_HTTP_PORT:-80}"
echo "  HTTPS Port: ${APP_PORT:-443}"
echo "  Certificate Method: ${CERT_METHOD:-selfsigned}"
if [ "${CERT_METHOD}" = "mkcert" ]; then
    echo "    └─ Using mkcert (locally-trusted, no browser warnings)"
elif [ "${CERT_METHOD}" = "letsencrypt" ]; then
    echo "    └─ Using Let's Encrypt (publicly-trusted)"
    echo "    └─ Domain: ${DOMAIN_NAME}"
else
    echo "    └─ Using self-signed (browser warnings expected)"
fi
echo ""

# Stop and remove existing containers
if docker volume inspect proxmox-postgres-data > /dev/null 2>&1; then
    echo -e "${BLUE}Backing up the existing database first...${NC}"
    if ! ./backup.sh; then
        echo -e "${RED}Error: The backup failed, so nothing was changed.${NC}"
        exit 1
    fi
fi

echo -e "${BLUE}Step 1: Cleaning up existing containers...${NC}"
# Never add --volumes here: it deletes the database, fees included.
docker compose down --remove-orphans 2>/dev/null || true
# Only the certificate is made again, so a changed CERT_METHOD takes effect.
docker volume rm proxmox-ssl-certs > /dev/null 2>&1 || true
echo -e "${GREEN}✓ Cleanup complete${NC}"
echo ""

# Remove old images
echo -e "${BLUE}Step 2: Removing old images...${NC}"
docker compose down --rmi local 2>/dev/null || true
echo -e "${GREEN}✓ Old images removed${NC}"
echo ""

# Build images from scratch (no cache)
echo -e "${BLUE}Step 3: Building Docker images (this may take a few minutes)...${NC}"
docker compose build --no-cache --progress=plain
if [ $? -ne 0 ]; then
    echo -e "${RED}Error: Failed to build Docker images${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Docker images built successfully${NC}"
echo ""

# Generate SSL certificates
echo -e "${BLUE}Step 4: Generating SSL certificates...${NC}"
docker compose --profile setup run --rm certbot
if [ $? -ne 0 ]; then
    echo -e "${RED}Error: Failed to generate SSL certificates${NC}"
    exit 1
fi
echo -e "${GREEN}✓ SSL certificates generated${NC}"
echo ""

# Start database first
echo -e "${BLUE}Step 5: Starting database...${NC}"
docker compose up -d postgres
echo "Waiting for database to be ready..."
sleep 10

# Check database health
MAX_RETRIES=30
RETRY_COUNT=0
while [ $RETRY_COUNT -lt $MAX_RETRIES ]; do
    if docker compose exec -T postgres pg_isready -U ${POSTGRES_USER:-proxmox} > /dev/null 2>&1; then
        echo -e "${GREEN}✓ Database is ready${NC}"
        break
    fi
    RETRY_COUNT=$((RETRY_COUNT + 1))
    echo "  Waiting... ($RETRY_COUNT/$MAX_RETRIES)"
    sleep 2
done

if [ $RETRY_COUNT -eq $MAX_RETRIES ]; then
    echo -e "${RED}Error: Database failed to start${NC}"
    docker compose logs postgres
    exit 1
fi
echo ""

# Start backend
echo -e "${BLUE}Step 6: Starting backend API...${NC}"
docker compose up -d backend
echo "Waiting for backend to be ready..."
sleep 15
docker compose logs backend | tail -20
echo -e "${GREEN}✓ Backend started${NC}"
echo ""

# Start frontend
echo -e "${BLUE}Step 7: Starting frontend...${NC}"
docker compose up -d frontend
echo -e "${GREEN}✓ Frontend started${NC}"
echo ""

# Start nginx
echo -e "${BLUE}Step 8: Starting nginx reverse proxy...${NC}"
docker compose up -d nginx backup
echo "Waiting for nginx to be ready..."
sleep 5
echo -e "${GREEN}✓ Nginx started${NC}"
echo ""

# Health checks
echo -e "${BLUE}Step 9: Running health checks...${NC}"
echo ""

# Check postgres
echo -n "  Database: "
if docker compose exec -T postgres pg_isready -U ${POSTGRES_USER:-proxmox} > /dev/null 2>&1; then
    echo -e "${GREEN}✓ Healthy${NC}"
else
    echo -e "${RED}✗ Unhealthy${NC}"
fi

# Check backend
echo -n "  Backend: "
if docker compose exec -T backend node /app/healthcheck.js > /dev/null 2>&1; then
    echo -e "${GREEN}✓ Healthy${NC}"
else
    echo -e "${RED}✗ Unhealthy (may still be starting)${NC}"
fi

# Check nginx
echo -n "  Nginx: "
if curl -skf https://localhost/health > /dev/null 2>&1; then
    echo -e "${GREEN}✓ Healthy${NC}"
else
    echo -e "${RED}✗ Unhealthy${NC}"
fi

echo ""

# Show running containers
echo -e "${BLUE}Running containers:${NC}"
docker compose ps
echo ""

# Success message
echo -e "${GREEN}=========================================${NC}"
echo -e "${GREEN}Deployment Complete!${NC}"
echo -e "${GREEN}=========================================${NC}"
echo ""
echo -e "${BLUE}Access the application:${NC}"
echo "  HTTPS: https://${DOMAIN_NAME:-localhost}"
echo "  HTTP:  http://${DOMAIN_NAME:-localhost}:${APP_HTTP_PORT:-80} (redirects to HTTPS)"
echo ""

# Certificate-specific instructions
if [ "${CERT_METHOD}" = "mkcert" ]; then
    echo -e "${GREEN}✓ Using mkcert - No browser warnings!${NC}"
    echo "  Your browser will trust the certificate automatically."
    echo ""
elif [ "${CERT_METHOD}" = "letsencrypt" ]; then
    echo -e "${GREEN}✓ Using Let's Encrypt - Publicly trusted certificate!${NC}"
    echo "  Your browser will trust the certificate automatically."
    echo ""
else
    echo -e "${YELLOW}⚠ Using self-signed certificate - Browser warnings expected.${NC}"
    echo "  Click 'Advanced' → 'Proceed to ${DOMAIN_NAME:-localhost}' to continue."
    echo ""
    echo -e "${BLUE}💡 Tip: For development without warnings, use mkcert:${NC}"
    echo "     1. Install: brew install mkcert (macOS)"
    echo "     2. Run: mkcert -install"
    echo "     3. Set CERT_METHOD=mkcert in .env"
    echo "     4. Redeploy: ./deploy.sh"
    echo ""
    echo "  See "Certificates" in README.md for details."
    echo ""
fi
echo -e "${BLUE}Useful commands:${NC}"
echo "  View logs:      ./logs.sh"
echo "  Stop all:       ./stop.sh"
echo "  Restart:        ./restart.sh"
echo "  Rebuild:        ./rebuild.sh"
echo "  Status:         ./status.sh"
echo ""
echo -e "${GREEN}Happy managing your Proxmox infrastructure!${NC}"

