# Containerized mkcert - No local installation needed!
FROM alpine:latest

# Install mkcert and dependencies
RUN apk add --no-cache \
    bash \
    curl \
    ca-certificates \
    nss-tools

# Download and install mkcert
RUN curl -JLO "https://dl.filippo.io/mkcert/latest?for=linux/amd64" && \
    chmod +x mkcert-v*-linux-amd64 && \
    mv mkcert-v*-linux-amd64 /usr/local/bin/mkcert

# Create directories
RUN mkdir -p /root/.local/share/mkcert /certs /ca-export

# Copy scripts
COPY setup-ca.sh /usr/local/bin/setup-ca.sh
COPY generate-cert.sh /usr/local/bin/generate-cert.sh
RUN chmod +x /usr/local/bin/*.sh

WORKDIR /certs

# Default command
CMD ["/bin/bash"]

