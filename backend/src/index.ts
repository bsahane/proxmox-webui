import express, { Request, Response } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import { config } from './config/index.js';
import { logger } from './utils/logger.js';
import { errorHandler } from './middleware/errorHandler.js';
import { autoStopRouter } from './routes/autoStop.js';
import { authRouter } from './routes/auth.js';
import { healthRouter } from './routes/health.js';
import { settingsRouter, upstream } from './routes/settings.js';
import { adminRouter } from './routes/admin.js';
import { feesRouter } from './routes/fees.js';
import { labsRouter } from './routes/labs.js';
import { adminMessagingRouter, updatesRouter } from './routes/messaging.js';
import { academyRouter, meRouter } from './routes/academy.js';
import { publicRouter } from './routes/public.js';
import { attachConsoleWebSocketUpgrade, consoleRouter } from './services/consoleProxy.js';
import { loadSettings, settings } from './services/settings.js';
import { syncPrimaryNode } from './services/nodes.js';
import { initDatabase } from './database/index.js';
import { startAutoStopScheduler } from './services/scheduler.js';
import { startAutoscaler, stopAutoscaler } from './services/autoscaler.js';
import { startPointsMeter, stopPointsMeter } from './services/points.js';
import { recoverJobs } from './services/jobs.js';
import { startOutbox, stopOutbox } from './services/whatsapp.js';
import { startDesk, stopDesk } from './services/desk.js';
import { startGrader, stopGrader } from './services/grading.js';

const app = express();

// Behind nginx: use X-Forwarded-For so rate limiting is per student, not per proxy.
app.set('trust proxy', 1);

// Security middleware (consoleProxy serves Proxmox's inline bootstrap script under /api/console, so CSP skips /api/console)
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
}));
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/console')) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
    );
  }
  next();
});

// No CORS: the UI is served from the same origin through nginx.

// Compression
app.use(compression());

// Body parsing (preserve raw bytes on payment webhooks for HMAC signature verification)
app.use(express.json({
  limit: '10mb',
  verify: (req, _res, buf) => {
    if (req.url?.startsWith('/api/public/webhooks/')) {
      (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
    }
  },
}));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Request logging
if (config.nodeEnv !== 'test') {
  app.use(morgan('combined', {
    stream: {
      write: (message: string) => logger.info(message.trim())
    }
  }));
}

// Rate limiting (skip static noVNC/xtermjs ES module bursts under /api/console/)
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1200,
  skip: (req) => req.path.startsWith('/console/'),
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/', limiter);

// Routes
app.use('/health', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/autostop', autoStopRouter);
app.use('/api/labs', labsRouter);
app.use('/api/console', consoleRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/admin/messaging', adminMessagingRouter); // before adminRouter, so the admin check runs once
app.use('/api/admin/fees', feesRouter);
app.use('/api/admin/academy', academyRouter);
app.use('/api/admin', adminRouter);
app.use('/api/updates', updatesRouter);
app.use('/api/public', publicRouter);
app.use('/api/me', meRouter);
// nginx asks this on every Proxmox request; nginx only exposes /api/, so it stays internal.
app.get('/internal/upstream', upstream);

// Root endpoint
app.get('/', (_req: Request, res: Response) => {
  res.json({
    name: 'Proxmox Web Backend API',
    version: '3.0.0',
    status: 'running',
    endpoints: {
      health: '/health',
      autoStop: '/api/autostop',
      settings: '/api/settings',
      admin: '/api/admin'
    }
  });
});

// 404 handler
app.use((req: Request, res: Response) => {
  res.status(404).json({
    error: 'Not Found',
    message: `Cannot ${req.method} ${req.path}`,
    path: req.path
  });
});

// Error handler (must be last)
app.use(errorHandler);

// Initialize database and start server
async function start() {
  try {
    // Initialize database
    logger.info('Initializing database connection...');
    await initDatabase();
    await loadSettings();
    await syncPrimaryNode();
    await recoverJobs();
    logger.info('Database initialized successfully');

    // Start auto-stop scheduler, points meter & multi-node autoscaler
    logger.info('Starting auto-stop scheduler, points meter and multi-node autoscaler...');
    startAutoStopScheduler();
    startPointsMeter();
    startAutoscaler();
    startOutbox();
    startDesk();
    await startGrader();
    logger.info('Auto-stop scheduler, points meter and multi-node autoscaler started');

    // Start server
    const server = app.listen(config.port, () => {
      logger.info(`Backend API server running on port ${config.port}`);
      logger.info(`Environment: ${config.nodeEnv}`);
      const { host, port } = settings();
      logger.info(host ? `Proxmox Host: ${host}:${port}` : 'No Proxmox host yet: finish setup on the sign-in page');
    });
    attachConsoleWebSocketUpgrade(server);

    // Graceful shutdown
    const gracefulShutdown = async (signal: string) => {
      logger.info(`${signal} received, shutting down gracefully...`);
      stopPointsMeter();
      stopAutoscaler();
      stopOutbox();
      stopDesk();
      stopGrader();
      server.close(() => {
        logger.info('HTTP server closed');
        process.exit(0);
      });

      // Force shutdown after 10 seconds
      setTimeout(() => {
        logger.error('Could not close connections in time, forcefully shutting down');
        process.exit(1);
      }, 10000);
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));

  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Start the application
start();

export default app;

