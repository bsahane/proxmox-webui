#!/bin/bash
set -e

# Certificate Generation Script
# Supports: mkcert, selfsigned, letsencrypt

# Configuration from environment
CERT_METHOD="${CERT_METHOD:-selfsigned}"
DOMAIN="${DOMAIN_NAME:-localhost}"
ADDITIONAL_DOMAINS="${ADDITIONAL_DOMAINS:-}"
EMAIL="${LETSENCRYPT_EMAIL:-}"
OUTPUT_DIR="${OUTPUT_DIR:-/etc/ssl/certs}"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo "========================================="
echo "SSL Certificate Generator"
echo "========================================="
echo ""
echo "Configuration:"
echo "  Method: $CERT_METHOD"
echo "  Domain: $DOMAIN"
echo "  Additional: $ADDITIONAL_DOMAINS"
echo "  Output: $OUTPUT_DIR"
echo ""

# Create output directory
mkdir -p "$OUTPUT_DIR"

# Function to generate self-signed certificate
generate_selfsigned() {
    echo -e "${BLUE}Generating self-signed certificate...${NC}"
    echo ""
    
    if [ -f "$OUTPUT_DIR/fullchain.pem" ] && [ -f "$OUTPUT_DIR/privkey.pem" ]; then
        echo -e "${YELLOW}⚠ Existing certificate found. Checking validity...${NC}"
        
        # Check if certificate is still valid
        if openssl x509 -in "$OUTPUT_DIR/fullchain.pem" -noout -checkend 86400 2>/dev/null; then
            DAYS_LEFT=$(openssl x509 -in "$OUTPUT_DIR/fullchain.pem" -noout -enddate | cut -d= -f2)
            echo -e "${GREEN}✓ Certificate is still valid until: $DAYS_LEFT${NC}"
            echo -e "${BLUE}Skipping generation. Delete existing files to regenerate.${NC}"
            return 0
        else
            echo -e "${YELLOW}Certificate expired or invalid. Generating new one...${NC}"
        fi
    else
        echo "Generating new self-signed certificate..."
    fi

    # Generate self-signed certificate
    openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
        -keyout "$OUTPUT_DIR/privkey.pem" \
        -out "$OUTPUT_DIR/fullchain.pem" \
        -subj "/C=US/ST=California/L=SanFrancisco/O=ProxmoxWebClient/CN=$DOMAIN" \
        -addext "subjectAltName=DNS:$DOMAIN,DNS:*.${DOMAIN},IP:127.0.0.1,IP:::1"

    echo "-----"
    echo ""
    echo -e "${GREEN}✓ Self-signed certificate generated successfully!${NC}"
    echo ""
    echo "Certificate details:"
    openssl x509 -in "$OUTPUT_DIR/fullchain.pem" -noout -subject -issuer -dates
    echo ""
    echo -e "${YELLOW}⚠ Note: Self-signed certificates will show security warnings in browsers.${NC}"
    echo -e "${YELLOW}   For production, use Let's Encrypt by setting CERT_METHOD=letsencrypt${NC}"
    echo -e "${BLUE}   For local development without warnings, use CERT_METHOD=mkcert${NC}"
}

# Function to use mkcert
generate_mkcert() {
    echo -e "${BLUE}Using mkcert for locally-trusted certificates...${NC}"
    echo ""
    
    # Check if mkcert is available
    if ! command -v mkcert &> /dev/null; then
        echo -e "${RED}✗ Error: mkcert is not installed!${NC}"
        echo ""
        echo "Please install mkcert on your HOST machine (not in Docker):"
        echo ""
        echo "  macOS:"
        echo "    brew install mkcert"
        echo "    brew install nss  # for Firefox"
        echo ""
        echo "  Linux:"
        echo "    # Install certutil first"
        echo "    sudo apt install libnss3-tools    # Debian/Ubuntu"
        echo "    sudo yum install nss-tools         # CentOS/RHEL"
        echo "    sudo pacman -S nss                 # Arch"
        echo ""
        echo "    # Then install mkcert"
        echo "    brew install mkcert                # if using Homebrew"
        echo "    # OR download from: https://github.com/FiloSottile/mkcert/releases"
        echo ""
        echo "  Windows:"
        echo "    choco install mkcert"
        echo "    # OR: scoop install mkcert"
        echo ""
        echo "After installation, run:"
        echo "  mkcert -install"
        echo ""
        echo -e "${YELLOW}Falling back to self-signed certificate...${NC}"
        generate_selfsigned
        return 1
    fi

    # Check if CA is installed
    if ! mkcert -CAROOT &> /dev/null; then
        echo -e "${YELLOW}⚠ mkcert CA not installed. Installing...${NC}"
        mkcert -install
        echo ""
    fi

    echo -e "${GREEN}✓ mkcert is available${NC}"
    echo "  CA Root: $(mkcert -CAROOT)"
    echo ""

    # Check if certificate already exists
    if [ -f "$OUTPUT_DIR/fullchain.pem" ] && [ -f "$OUTPUT_DIR/privkey.pem" ]; then
        echo -e "${YELLOW}⚠ Existing certificate found${NC}"
        
        # Check if still valid
        if openssl x509 -in "$OUTPUT_DIR/fullchain.pem" -noout -checkend 86400 2>/dev/null; then
            DAYS_LEFT=$(openssl x509 -in "$OUTPUT_DIR/fullchain.pem" -noout -enddate | cut -d= -f2)
            echo -e "${GREEN}✓ Certificate is still valid until: $DAYS_LEFT${NC}"
            echo -e "${BLUE}Skipping generation. Delete existing files to regenerate.${NC}"
            return 0
        fi
    fi

    # Build domains list
    DOMAINS="$DOMAIN"
    if [ -n "$ADDITIONAL_DOMAINS" ]; then
        DOMAINS="$DOMAINS $ADDITIONAL_DOMAINS"
    fi

    echo "Generating mkcert certificate for:"
    for d in $DOMAINS; do
        echo "  - $d"
    done
    echo ""

    # Generate certificate with mkcert
    cd "$OUTPUT_DIR"
    
    # mkcert generates files with specific names, we need to rename them
    TEMP_CERT="$(echo $DOMAIN | sed 's/[^a-zA-Z0-9]/-/g')"
    
    if mkcert -cert-file "$OUTPUT_DIR/fullchain.pem" -key-file "$OUTPUT_DIR/privkey.pem" $DOMAINS; then
        echo ""
        echo -e "${GREEN}✓ mkcert certificate generated successfully!${NC}"
        echo ""
        echo "Certificate details:"
        openssl x509 -in "$OUTPUT_DIR/fullchain.pem" -noout -subject -issuer -dates
        echo ""
        echo -e "${GREEN}✓ This certificate is trusted by your system!${NC}"
        echo -e "${GREEN}✓ No browser warnings will be shown.${NC}"
        echo ""
        echo -e "${BLUE}Note: The certificate is only valid on this machine.${NC}"
        echo -e "${BLUE}      To trust on other devices, install CA from: $(mkcert -CAROOT)/rootCA.pem${NC}"
    else
        echo -e "${RED}✗ mkcert generation failed!${NC}"
        echo -e "${YELLOW}Falling back to self-signed certificate...${NC}"
        generate_selfsigned
        return 1
    fi
}

# Function to generate Let's Encrypt certificate
generate_letsencrypt() {
    echo -e "${BLUE}Generating Let's Encrypt certificate...${NC}"
    echo ""

    # Validate domain is not localhost or private IP
    if [[ "$DOMAIN" == "localhost" ]] || [[ "$DOMAIN" == "127.0.0.1" ]] || [[ "$DOMAIN" == *".local" ]]; then
        echo -e "${RED}✗ Error: Let's Encrypt does NOT work with localhost, private IPs, or .local domains!${NC}"
        echo ""
        echo "Let's Encrypt requires:"
        echo "  1. A publicly accessible domain name"
        echo "  2. DNS pointing to this server"
        echo "  3. Port 80 accessible from the internet"
        echo ""
        echo "Your domain: $DOMAIN"
        echo ""
        echo -e "${YELLOW}For local development, use:${NC}"
        echo -e "  ${GREEN}CERT_METHOD=mkcert${NC}     (recommended - no browser warnings)"
        echo -e "  ${YELLOW}CERT_METHOD=selfsigned${NC}  (works everywhere but shows warnings)"
        echo ""
        echo -e "${YELLOW}Falling back to self-signed certificate...${NC}"
        generate_selfsigned
        return 1
    fi

    # Check if email is provided
    if [ -z "$EMAIL" ]; then
        echo -e "${RED}✗ Error: LETSENCRYPT_EMAIL is required for Let's Encrypt!${NC}"
        echo ""
        echo "Please set LETSENCRYPT_EMAIL in your .env file:"
        echo "  LETSENCRYPT_EMAIL=your-email@example.com"
        echo ""
        echo -e "${YELLOW}Falling back to self-signed certificate...${NC}"
        generate_selfsigned
        return 1
    fi

    # Check if certificate already exists and is valid
    if [ -f "$OUTPUT_DIR/fullchain.pem" ] && [ -f "$OUTPUT_DIR/privkey.pem" ]; then
        echo -e "${YELLOW}⚠ Existing certificate found. Checking validity...${NC}"
        
        if openssl x509 -in "$OUTPUT_DIR/fullchain.pem" -noout -checkend 2592000 2>/dev/null; then
            DAYS_LEFT=$(openssl x509 -in "$OUTPUT_DIR/fullchain.pem" -noout -enddate | cut -d= -f2)
            echo -e "${GREEN}✓ Certificate is valid until: $DAYS_LEFT${NC}"
            echo -e "${BLUE}Skipping generation. Certificate will auto-renew when needed.${NC}"
            return 0
        else
            echo -e "${YELLOW}Certificate needs renewal...${NC}"
        fi
    fi

    # Build domains list
    DOMAIN_ARGS="-d $DOMAIN"
    if [ -n "$ADDITIONAL_DOMAINS" ]; then
        for additional_domain in $ADDITIONAL_DOMAINS; do
            DOMAIN_ARGS="$DOMAIN_ARGS -d $additional_domain"
        done
    fi

    echo "Requesting Let's Encrypt certificate for:"
    echo "  Primary: $DOMAIN"
    if [ -n "$ADDITIONAL_DOMAINS" ]; then
        for d in $ADDITIONAL_DOMAINS; do
            echo "  Additional: $d"
        done
    fi
    echo ""

    # Use certbot to generate certificate
    if certbot certonly --standalone \
        --non-interactive \
        --agree-tos \
        --email "$EMAIL" \
        $DOMAIN_ARGS \
        --cert-path "$OUTPUT_DIR/fullchain.pem" \
        --key-path "$OUTPUT_DIR/privkey.pem" \
        --preferred-challenges http; then
        
        echo ""
        echo -e "${GREEN}✓ Let's Encrypt certificate generated successfully!${NC}"
        echo ""
        echo "Certificate details:"
        openssl x509 -in "$OUTPUT_DIR/fullchain.pem" -noout -subject -issuer -dates
        echo ""
        echo -e "${GREEN}✓ Certificate is publicly trusted!${NC}"
        echo -e "${BLUE}Certificate will auto-renew before expiration.${NC}"
    else
        echo -e "${RED}✗ Let's Encrypt generation failed!${NC}"
        echo ""
        echo "Common issues:"
        echo "  1. Domain DNS not pointing to this server"
        echo "  2. Port 80 not accessible from internet"
        echo "  3. Firewall blocking connections"
        echo "  4. Rate limits exceeded (try again later)"
        echo ""
        echo -e "${YELLOW}Falling back to self-signed certificate...${NC}"
        generate_selfsigned
        return 1
    fi
}

# Main execution
case "$CERT_METHOD" in
    mkcert)
        generate_mkcert
        ;;
    selfsigned)
        generate_selfsigned
        ;;
    letsencrypt)
        generate_letsencrypt
        ;;
    *)
        echo -e "${RED}✗ Error: Unknown CERT_METHOD: $CERT_METHOD${NC}"
        echo ""
        echo "Valid options:"
        echo "  - mkcert       (locally-trusted, no browser warnings)"
        echo "  - selfsigned   (works everywhere, browser warnings)"
        echo "  - letsencrypt  (publicly-trusted, requires public domain)"
        echo ""
        echo -e "${YELLOW}Falling back to self-signed...${NC}"
        generate_selfsigned
        ;;
esac

echo ""
echo "========================================="
echo "Certificate generation complete!"
echo "========================================="
echo ""
echo "Files created:"
echo "  Certificate: $OUTPUT_DIR/fullchain.pem"
echo "  Private Key: $OUTPUT_DIR/privkey.pem"
echo ""
echo "You can now start the nginx service."
