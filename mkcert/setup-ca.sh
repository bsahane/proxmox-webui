#!/bin/bash
set -e

# Containerized mkcert CA Setup
# Creates a Certificate Authority in Docker - no local installation needed!

echo "========================================="
echo "Containerized mkcert CA Setup"
echo "========================================="
echo ""

# Check if CA already exists
if [ -f "/root/.local/share/mkcert/rootCA.pem" ]; then
    echo "✓ mkcert CA already exists!"
    echo ""
    echo "CA Location: /root/.local/share/mkcert/"
    ls -lh /root/.local/share/mkcert/
else
    echo "Creating new mkcert CA..."
    echo ""
    
    # Create CA
    mkcert -install
    
    echo ""
    echo "✓ mkcert CA created successfully!"
fi

echo ""
echo "CA Root Directory: $(mkcert -CAROOT)"
echo ""

# Export CA for host installation
echo "Exporting CA certificate for host installation..."
cp /root/.local/share/mkcert/rootCA.pem /ca-export/mkcert-ca.pem
echo "✓ CA exported to /ca-export/mkcert-ca.pem"
echo ""

echo "========================================="
echo "CA Setup Complete!"
echo "========================================="
echo ""
echo "Next steps:"
echo "  1. The CA certificate is available at: ./ca-export/mkcert-ca.pem"
echo "  2. Import this certificate to your OS trust store"
echo "  3. Run './scripts/generate-mkcert-cert.sh' to create certificates"
echo ""

