# SSL Certificate Setup Guide

This guide explains the three certificate methods available and when to use each one.

---

## 🎯 Quick Comparison

| Method | Use Case | Browser Warnings | Setup Complexity | Cost |
|--------|----------|------------------|------------------|------|
| **mkcert** | Local development (localhost) | ❌ NO warnings! | Easy (requires install) | Free |
| **self-signed** | Any environment | ⚠️ YES warnings | Zero config | Free |
| **Let's Encrypt** | Production (public domains) | ❌ NO warnings | Moderate (needs DNS) | Free |

---

## 📋 Method 1: mkcert (RECOMMENDED for localhost)

### ✅ Best For
- Local development on `localhost`, `127.0.0.1`
- Development on `.local` domains
- Testing SSL features without warnings
- Team development environments

### ✨ Advantages
- **NO browser security warnings**
- Certificates are automatically trusted by your system
- Perfect for localhost development
- Easy to set up
- Works with all browsers (Chrome, Firefox, Safari, Edge)

### ⚠️ Limitations
- Only trusted on machines where mkcert CA is installed
- Not for production or public-facing sites
- Requires mkcert installation on host machine

### 🛠️ Setup Instructions

#### Step 1: Install mkcert on your HOST machine

**macOS:**
```bash
brew install mkcert
brew install nss  # For Firefox support
```

**Linux:**
```bash
# Install certutil first
sudo apt install libnss3-tools    # Debian/Ubuntu
# OR
sudo yum install nss-tools         # CentOS/RHEL/Fedora
# OR
sudo pacman -S nss                 # Arch
# OR
sudo zypper install mozilla-nss-tools  # openSUSE

# Then install mkcert
brew install mkcert  # If using Homebrew
# OR download from: https://github.com/FiloSottile/mkcert/releases
```

**Windows:**
```powershell
# Using Chocolatey
choco install mkcert

# OR using Scoop
scoop bucket add extras
scoop install mkcert
```

#### Step 2: Install the local CA

```bash
mkcert -install
```

This creates a local Certificate Authority and installs it in your system's trust store.

#### Step 3: Configure your `.env` file

```bash
# Copy the template
cp env.template .env

# Edit .env
CERT_METHOD=mkcert
DOMAIN_NAME=localhost
# Optional: Add additional domains
ADDITIONAL_DOMAINS="127.0.0.1 proxmox.local *.proxmox.local"
```

#### Step 4: Deploy

```bash
./deploy.sh
```

### 📝 Advanced: Using Existing mkcert CA

If you already have an mkcert CA installed, you can reuse it:

1. Uncomment this line in `docker-compose.yml`:
   ```yaml
   - ${HOME}/.local/share/mkcert:/root/.local/share/mkcert:ro
   ```

2. Find your CA location:
   ```bash
   mkcert -CAROOT
   ```

3. Update the volume mount if your CA is in a different location.

---

## 📋 Method 2: Self-signed Certificates (DEFAULT)

### ✅ Best For
- Quick testing without any setup
- Isolated networks
- When mkcert isn't available
- Internal tools where warnings are acceptable

### ✨ Advantages
- **Zero configuration required**
- Works everywhere
- No external dependencies
- No installation needed

### ⚠️ Limitations
- Shows security warnings in browsers
- Need to click "Accept Risk" or "Proceed Anyway"
- Certificates not trusted by default
- May be blocked by strict security policies

### 🛠️ Setup Instructions

#### Step 1: Configure your `.env` file

```bash
# Copy the template
cp env.template .env

# Edit .env
CERT_METHOD=selfsigned
DOMAIN_NAME=localhost
```

#### Step 2: Deploy

```bash
./deploy.sh
```

### 🖱️ Accepting Self-signed Certificates in Browsers

**Chrome/Edge:**
1. Visit https://localhost
2. Click "Advanced"
3. Click "Proceed to localhost (unsafe)"

**Firefox:**
1. Visit https://localhost
2. Click "Advanced"
3. Click "Accept the Risk and Continue"

**Safari:**
1. Visit https://localhost
2. Click "Show Details"
3. Click "visit this website"
4. Click "Visit Website" again

---

## 📋 Method 3: Let's Encrypt (Production Only)

### ✅ Best For
- **Production deployments**
- Public-facing websites
- Sites with real domain names
- When you need publicly trusted certificates

### ✨ Advantages
- **Free, trusted certificates**
- Automatically trusted by all browsers
- Auto-renewal (90-day validity)
- Industry standard

### ⚠️ Limitations
- **Does NOT work with `localhost`, `127.0.0.1`, or `.local` domains**
- Requires publicly accessible domain
- DNS must point to your server
- Port 80 must be accessible from internet
- Rate limits apply (50 certificates per week per domain)

### 🛠️ Setup Instructions

#### Step 1: Prerequisites

**Required:**
- A public domain name (e.g., `proxmox.yourdomain.com`)
- DNS A record pointing to your server's public IP
- Port 80 open and accessible from the internet
- A valid email address

**Verify DNS:**
```bash
# Check if DNS is pointing to your server
nslookup proxmox.yourdomain.com

# Or
dig proxmox.yourdomain.com A
```

**Verify Port 80:**
```bash
# From another machine or online tool
curl -I http://your-domain.com
```

#### Step 2: Configure your `.env` file

```bash
# Copy the template
cp env.template .env

# Edit .env
CERT_METHOD=letsencrypt
DOMAIN_NAME=proxmox.yourdomain.com  # MUST be your real domain
LETSENCRYPT_EMAIL=your-email@example.com

# Optional: Add additional domains (must point to same server)
ADDITIONAL_DOMAINS="www.proxmox.yourdomain.com api.proxmox.yourdomain.com"
```

#### Step 3: Configure Firewall

```bash
# Allow port 80 (required for HTTP-01 challenge)
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp

# Or with firewalld
sudo firewall-cmd --permanent --add-service=http
sudo firewall-cmd --permanent --add-service=https
sudo firewall-cmd --reload
```

#### Step 4: Deploy

```bash
./deploy.sh
```

### 🔄 Certificate Renewal

Let's Encrypt certificates are valid for 90 days. The system will automatically attempt to renew them.

To manually renew:
```bash
docker compose run --rm certbot
```

### 🚨 Troubleshooting Let's Encrypt

**Error: "Domain not publicly accessible"**
- Verify DNS: `nslookup your-domain.com`
- Check port 80 is open: `curl -I http://your-domain.com`
- Check firewall rules

**Error: "Rate limit exceeded"**
- Let's Encrypt limits: 50 certificates per week per domain
- Use staging environment for testing:
  ```bash
  # Add to .env
  LETSENCRYPT_STAGING=true
  ```

**Error: "Invalid email"**
- Make sure `LETSENCRYPT_EMAIL` is set to a valid email
- Let's Encrypt uses this for expiration notices

---

## 🔧 Switching Between Methods

### From Self-signed to mkcert

1. Install mkcert (see Method 1)
2. Update `.env`: `CERT_METHOD=mkcert`
3. Rebuild: `./rebuild.sh`

### From mkcert to Let's Encrypt

1. Configure DNS and firewall (see Method 3)
2. Update `.env`:
   ```bash
   CERT_METHOD=letsencrypt
   DOMAIN_NAME=your-real-domain.com
   LETSENCRYPT_EMAIL=your-email@example.com
   ```
3. Rebuild: `./rebuild.sh`

### Regenerating Certificates

```bash
# Stop services
./stop.sh

# Remove old certificates
docker volume rm proxmox-ssl-certs

# Rebuild and restart
./deploy.sh
```

---

## 📱 Mobile Device Trust

### For mkcert

1. Find your CA certificate:
   ```bash
   mkcert -CAROOT
   ```

2. Copy `rootCA.pem` to your mobile device

3. **iOS:**
   - Send via AirDrop or email
   - Open the file
   - Go to Settings → Profile Downloaded
   - Install the profile
   - Go to Settings → General → About → Certificate Trust Settings
   - Enable full trust for the mkcert CA

4. **Android:**
   - Send via email or USB
   - Open the file
   - Go to Settings → Security → Install from storage
   - Select the certificate
   - Enable it for VPN and apps

### For Self-signed

Mobile browsers will show warnings similar to desktop. You'll need to accept the risk on each device.

### For Let's Encrypt

No action needed - automatically trusted by all devices!

---

## 🎓 Best Practices

### Development

✅ **Use mkcert:**
```bash
CERT_METHOD=mkcert
DOMAIN_NAME=localhost
```

Why: No browser warnings, perfect for local development.

### Testing

✅ **Use self-signed:**
```bash
CERT_METHOD=selfsigned
DOMAIN_NAME=localhost
```

Why: Zero setup, works everywhere, warnings are acceptable for testing.

### Production

✅ **Use Let's Encrypt:**
```bash
CERT_METHOD=letsencrypt
DOMAIN_NAME=proxmox.yourdomain.com
LETSENCRYPT_EMAIL=admin@yourdomain.com
```

Why: Free, trusted, automatic renewal.

---

## ❓ FAQ

### Q: Can I use Let's Encrypt with localhost?
**A:** No. Let's Encrypt requires a public domain with DNS validation. Use mkcert for localhost.

### Q: Which method is most secure?
**A:** All methods use the same encryption strength. The difference is in trust:
- mkcert: Trusted by your system
- Self-signed: Not trusted (requires manual acceptance)
- Let's Encrypt: Publicly trusted by all systems

### Q: Do I need to renew mkcert certificates?
**A:** Yes, but they're valid for 10 years by default (much longer than Let's Encrypt's 90 days).

### Q: Can I use the same certificates across multiple machines?
**A:** 
- mkcert: Need to install the CA on each machine
- Self-signed: Will show warnings on all machines
- Let's Encrypt: Works on all machines automatically

### Q: How do I check which method is currently active?
**A:** Check your `.env` file:
```bash
cat .env | grep CERT_METHOD
```

### Q: Can I use wildcard certificates?
**A:**
- mkcert: Yes! `*.yourdomain.local`
- Self-signed: Yes! `*.yourdomain.local`
- Let's Encrypt: Yes, but requires DNS-01 challenge (more complex)

---

## 🔗 Additional Resources

- [mkcert GitHub](https://github.com/FiloSottile/mkcert) - Documentation and installation guides
- [Let's Encrypt Documentation](https://letsencrypt.org/docs/) - Official Let's Encrypt docs
- [SSL Labs Test](https://www.ssllabs.com/ssltest/) - Test your SSL configuration
- [Certificate Transparency](https://crt.sh/) - Search public certificates

---

## 🆘 Getting Help

If you encounter issues:

1. **Check logs:**
   ```bash
   docker logs proxmox-certbot
   docker logs proxmox-nginx
   ```

2. **Verify configuration:**
   ```bash
   cat .env | grep -E "CERT_METHOD|DOMAIN_NAME|LETSENCRYPT_EMAIL"
   ```

3. **Test certificate:**
   ```bash
   openssl s_client -connect localhost:443 -servername localhost
   ```

4. **Check nginx status:**
   ```bash
   docker exec proxmox-nginx nginx -t
   ```

---

**Need more help?** Check the main README.md or open an issue on GitHub.

