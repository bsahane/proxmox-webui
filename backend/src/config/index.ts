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
    maxConnections: 20,
    idleTimeout: 30000,
    connectionTimeout: 2000,
  },

  // Proxmox configuration
  proxmox: {
    host: process.env.PROXMOX_HOST || 'localhost',
    port: parseInt(process.env.PROXMOX_PORT || '8006', 10),
  },

  // Security
  sessionSecret: process.env.SESSION_SECRET || 'change-this-secret',
  jwtSecret: process.env.JWT_SECRET || 'change-this-jwt-secret',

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

