# Multi-stage build for optimized production image
# Stage 1: Build
FROM node:22-alpine AS builder

# Set working directory
WORKDIR /app

# Install dependencies for node-gyp and native modules
RUN apk add --no-cache python3 make g++

# Copy package files
COPY package*.json ./

# Install ALL dependencies (including dev dependencies for build)
RUN npm ci --production=false && \
    npm cache clean --force

# Copy source code
COPY . .

# Build arguments
ARG NODE_ENV=production

# Set environment variables for build
ENV NODE_ENV=${NODE_ENV}

# Build the application
RUN npm run build

# Verify build output
RUN ls -la /app/dist

# Stage 2: Production - lightweight serving container
FROM nginx:alpine

# Install utilities
RUN apk add --no-cache \
    ca-certificates \
    tzdata

# Copy built files from builder stage
COPY --from=builder /app/dist /usr/share/nginx/html

# Always revalidate index.html so mobile browsers pick up fresh bundle hashes immediately after deploys
RUN printf 'server {\n  listen 80;\n  server_name localhost;\n  root /usr/share/nginx/html;\n  index index.html;\n  location = /index.html {\n    add_header Cache-Control "no-cache, must-revalidate" always;\n  }\n  location /assets/ {\n    add_header Cache-Control "public, max-age=31536000, immutable" always;\n  }\n  location / {\n    add_header Cache-Control "no-cache, must-revalidate" always;\n    try_files $uri $uri/ /index.html;\n  }\n}\n' > /etc/nginx/conf.d/default.conf

# Create nginx user (if not exists)
RUN addgroup -g 101 -S nginx 2>/dev/null || true && \
    adduser -S -D -H -u 101 -h /var/cache/nginx -s /sbin/nologin -G nginx -g nginx nginx 2>/dev/null || true

# Create necessary directories and set proper permissions
RUN mkdir -p /var/cache/nginx/client_temp \
    /var/cache/nginx/proxy_temp \
    /var/cache/nginx/fastcgi_temp \
    /var/cache/nginx/uwsgi_temp \
    /var/cache/nginx/scgi_temp \
    /var/run && \
    chown -R nginx:nginx /usr/share/nginx/html \
    /var/cache/nginx \
    /var/run && \
    chmod -R 755 /usr/share/nginx/html \
    /var/cache/nginx && \
    chmod 777 /var/run

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://127.0.0.1/ || exit 1

# Labels
LABEL maintainer="Proxmox Web Client"
LABEL version="3.0"
LABEL description="Automated Proxmox Web Client - Frontend"

# Run as non-root user
USER nginx

# Expose port (note: this is informational, actual nginx config determines listening port)
EXPOSE 80

# Start nginx
CMD ["nginx", "-g", "daemon off;"]

