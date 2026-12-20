import express, { Request, Response } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import { config } from './config/index.js';
import { logger } from './utils/logger.js';
import { errorHandler } from './middleware/errorHandler.js';
import { autoStopRouter } from './routes/autoStop.js';
import { healthRouter } from './routes/health.js';
import { settingsRouter, upstream } from './routes/settings.js';
import { adminRouter } from './routes/admin.js';
import { labsRouter } from './routes/labs.js';
import { loadSettings, settings } from './services/settings.js';
import { initDatabase } from './database/index.js';
import { startAutoStopScheduler } from './services/scheduler.js';
import { recoverJobs } from './services/jobs.js';

const app = express();

// Behind nginx: use X-Forwarded-For so rate limiting is per student, not per proxy.
app.set('trust proxy', 1);

// Security middleware
app.use(helmet({
  contentSecurityPolicy: false, // Disable for API
  crossOriginEmbedderPolicy: false,
}));

// No CORS: the UI is served from the same origin through nginx.

// Compression
app.use(compression());

// Body parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Request logging
if (config.nodeEnv !== 'test') {
  app.use(morgan('combined', {
    stream: {
      write: (message: string) => logger.info(message.trim())
    }
  }));
}

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 600, // the lab page polls schedules every 15s
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/', limiter);

// Routes
app.use('/health', healthRouter);
app.use('/api/autostop', autoStopRouter);
app.use('/api/labs', labsRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/admin', adminRouter);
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
    await recoverJobs();
    logger.info('Database initialized successfully');

    // Start auto-stop scheduler
    logger.info('Starting auto-stop scheduler...');
    startAutoStopScheduler();
    logger.info('Auto-stop scheduler started');

    // Start server
    const server = app.listen(config.port, () => {
      logger.info(`Backend API server running on port ${config.port}`);
      logger.info(`Environment: ${config.nodeEnv}`);
      const { host, port } = settings();
      logger.info(host ? `Proxmox Host: ${host}:${port}` : 'No Proxmox host yet: finish setup on the sign-in page');
    });

    // Graceful shutdown
    const gracefulShutdown = async (signal: string) => {
      logger.info(`${signal} received, shutting down gracefully...`);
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

