FROM nginx:alpine

# Install required packages
RUN apk add --no-cache \
    bash \
    openssl \
    ca-certificates \
    curl \
    gettext

# Create directories
RUN mkdir -p /etc/nginx/ssl \
    /var/log/nginx \
    /var/cache/nginx

# Copy nginx configuration templates
ENV PUBLIC_DOMAIN_NAME=""
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY entrypoint.sh /docker-entrypoint.d/50-custom-entrypoint.sh

# Make entrypoint executable
RUN chmod +x /docker-entrypoint.d/50-custom-entrypoint.sh

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD curl -kf https://localhost/health || exit 1

# Labels
LABEL maintainer="Proxmox Web Client"
LABEL version="3.0"
LABEL description="Nginx reverse proxy with auto SSL"

EXPOSE 80 443

CMD ["nginx", "-g", "daemon off;"]

