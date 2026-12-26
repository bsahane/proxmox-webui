import { config as dotenvConfig } from 'dotenv';

// Load environment variables
dotenvConfig();

export const config = {
  nodeEnv: process.env.NODE_ENV || 'production',
  port: parseInt(process.env.PORT || '3000', 10),
  
  // Database configuration
  database: {
    host: process.env.POSTGRES_HOST || 'postgres',
    port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
    database: process.env.POSTGRES_DB || 'proxmox_web',
    user: process.env.POSTGRES_USER || 'proxmox',
    password: process.env.POSTGRES_PASSWORD || '',
    maxConnections: process.env.NODE_ENV === 'test' ? 4 : 20,
    idleTimeout: process.env.NODE_ENV === 'test' ? 5000 : 30000,
    connectionTimeout: process.env.NODE_ENV === 'test' ? 15000 : 2000,
  },

  // Proxmox configuration
  proxmox: {
    // Defaults only: the admin panel overrides these (stored in app_settings).
    host: process.env.PROXMOX_HOST || '',
    port: parseInt(process.env.PROXMOX_PORT || '8006', 10),
    // user@realm!tokenid=secret — used only by the auto-stop scheduler
    apiToken: process.env.PROXMOX_API_TOKEN || '',
  },

  // Snapshot that "Rebuild" rolls back to
  labSnapshot: process.env.LAB_SNAPSHOT || 'initial',

  // Key for AES-256-GCM encryption of per-node API tokens & power credentials
  tokenEncryptionKey: process.env.TOKEN_ENCRYPTION_KEY || '',

  // WhatsApp gateway. Starting values only: the admin panel overrides them.
  openwa: {
    url: process.env.OPENWA_URL || '',
    apiKey: process.env.OPENWA_API_KEY || '',
  },

  // Logging
  logLevel: process.env.LOG_LEVEL || 'info',

  // Auto-stop scheduler
  scheduler: {
    checkInterval: '*/1 * * * *', // Every minute
    enabled: true,
  }
};

// Validate required environment variables
const requiredEnvVars = ['POSTGRES_PASSWORD'];
for (const envVar of requiredEnvVars) {
  if (!process.env[envVar]) {
    throw new Error(`Missing required environment variable: ${envVar}`);
  }
}

