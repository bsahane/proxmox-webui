# Multi-method SSL Certificate Generator
# Supports: mkcert, self-signed, Let's Encrypt

FROM alpine:latest

# Install required packages
RUN apk add --no-cache \
    openssl \
    bash \
    ca-certificates \
    curl \
    certbot

# Install mkcert
# Download the latest mkcert binary for Linux
RUN curl -JLO "https://dl.filippo.io/mkcert/latest?for=linux/amd64" && \
    chmod +x mkcert-v*-linux-amd64 && \
    mv mkcert-v*-linux-amd64 /usr/local/bin/mkcert

# Copy certificate generation script
COPY generate-certs.sh /usr/local/bin/generate-certs.sh
RUN chmod +x /usr/local/bin/generate-certs.sh

# Create directories
RUN mkdir -p /etc/ssl/certs /root/.local/share/mkcert

# Set working directory
WORKDIR /etc/ssl/certs

# Default command
CMD ["/usr/local/bin/generate-certs.sh"]
