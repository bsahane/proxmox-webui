# SSL Certificate Quick Start

Choose your certificate method based on your use case:

---

## 🏆 Option 1: mkcert (RECOMMENDED for localhost)

**✨ NO browser warnings! Perfect for local development.**

### Quick Setup (5 minutes)

```bash
# 1. Install mkcert on HOST machine
# macOS:
brew install mkcert && mkcert -install

# Linux:
# See https://github.com/FiloSottile/mkcert#linux for your distro
# Then: mkcert -install

# Windows:
choco install mkcert
# Then: mkcert -install

# 2. Configure .env
cd proxmox-web-docker
cp env.template .env
nano .env

# Set these values:
CERT_METHOD=mkcert
DOMAIN_NAME=localhost

# 3. Deploy
./deploy.sh

# 4. Access
open https://localhost  # NO security warnings! 🎉
```

---

## 🎯 Option 2: Self-signed (DEFAULT)

**⚡ Zero setup, works everywhere (but shows warnings).**

### Quick Setup (1 minute)

```bash
# 1. Configure .env
cd proxmox-web-docker
cp env.template .env
nano .env

# Set these values:
CERT_METHOD=selfsigned  # or just leave default
DOMAIN_NAME=localhost

# 2. Deploy
./deploy.sh

# 3. Access
open https://localhost
# Click "Advanced" → "Proceed to localhost"
```

---

## 🌐 Option 3: Let's Encrypt (PRODUCTION ONLY)

**🔒 Publicly trusted certificates for real domains.**

⚠️ **Does NOT work with localhost, 127.0.0.1, or .local domains!**

### Requirements
- ✅ Public domain name (e.g., proxmox.yourdomain.com)
- ✅ DNS pointing to your server
- ✅ Port 80 accessible from internet

### Quick Setup (10 minutes)

```bash
# 1. Verify DNS
nslookup proxmox.yourdomain.com
# Should show your server's public IP

# 2. Open firewall
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp

# 3. Configure .env
cd proxmox-web-docker
cp env.template .env
nano .env

# Set these values:
CERT_METHOD=letsencrypt
DOMAIN_NAME=proxmox.yourdomain.com  # Your REAL domain!
LETSENCRYPT_EMAIL=admin@yourdomain.com

# 4. Deploy
./deploy.sh

# 5. Access
open https://proxmox.yourdomain.com  # Trusted certificate! 🎉
```

---

## 📊 Comparison

| Feature | mkcert | self-signed | Let's Encrypt |
|---------|--------|-------------|---------------|
| **Browser Warnings** | ❌ None | ⚠️ Yes | ❌ None |
| **Setup Time** | 5 min | 1 min | 10 min |
| **Works with localhost** | ✅ Yes | ✅ Yes | ❌ NO |
| **Requires Install** | ✅ mkcert | ❌ None | ❌ None |
| **Public Trust** | ❌ No | ❌ No | ✅ Yes |
| **Best For** | Development | Testing | Production |

---

## 🔄 Switching Methods

```bash
# 1. Stop services
./stop.sh

# 2. Remove old certificates
docker volume rm proxmox-ssl-certs

# 3. Update .env
nano .env
# Change CERT_METHOD=xxx

# 4. Rebuild
./deploy.sh
```

---

## 📖 Need More Details?

See **[CERTIFICATE-SETUP.md](CERTIFICATE-SETUP.md)** for:
- Detailed installation instructions for each method
- Troubleshooting guides
- Mobile device setup
- Advanced configurations
- FAQ

---

## 🆘 Quick Troubleshooting

### "mkcert: command not found"
```bash
# Install mkcert first!
# macOS: brew install mkcert
# Linux: See https://github.com/FiloSottile/mkcert#linux
# Windows: choco install mkcert
```

### "Let's Encrypt failed"
```bash
# Check DNS
nslookup your-domain.com

# Check port 80
curl -I http://your-domain.com

# Check .env
cat .env | grep -E "CERT_METHOD|DOMAIN_NAME|LETSENCRYPT_EMAIL"
```

### "Certificate already exists"
```bash
# Remove and regenerate
docker volume rm proxmox-ssl-certs
./deploy.sh
```

---

**👉 Recommended for most users: Start with `mkcert` for development!**

