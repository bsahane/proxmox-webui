import { Router, Request, Response } from 'express';
import { pool } from '../database/index.js';
import { activeGradingCount } from '../services/grading.js';
import { getLoopHeartbeats } from '../services/leader.js';
import { settings } from '../services/settings.js';
import { logger } from '../utils/logger.js';

export const healthRouter = Router();

const MAX_HEALTHY_RSS_MB = 1536;

// Basic health check
healthRouter.get('/', async (_req: Request, res: Response) => {
  try {
    const dbStart = Date.now();
    await pool.query('SELECT 1');
    const dbTime = Date.now() - dbStart;
    const mem = process.memoryUsage();

    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      database: {
        connected: true,
        responseTime: `${dbTime}ms`,
      },
      memory: {
        rssMb: Math.round(mem.rss / 1024 / 1024),
        used: Math.round(mem.heapUsed / 1024 / 1024),
        total: Math.round(mem.heapTotal / 1024 / 1024),
        unit: 'MB',
      },
    });
  } catch (error) {
    logger.error('Health check failed', error);
    res.status(503).json({
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      error: 'Database connection failed',
    });
  }
});

// Detailed health check (RSS memory threshold, loop heartbeats, outbox backlog, grader queue & Proxmox setup)
healthRouter.get('/detailed', async (_req: Request, res: Response) => {
  try {
    const checks = {
      database: false,
      memory: false,
    };

    let outboxQueued = 0;
    let dbGradingQueuedOrRunning = 0;

    try {
      const [outboxRes, gradingRes] = await Promise.all([
        pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM wa_messages WHERE status = 'queued'`),
        pool.query<{ n: number }>(
          `SELECT COUNT(*)::int AS n FROM exam_attempts WHERE grade_state IN ('queued', 'running')`,
        ),
      ]);
      checks.database = true;
      outboxQueued = Number(outboxRes.rows[0]?.n ?? 0);
      dbGradingQueuedOrRunning = Number(gradingRes.rows[0]?.n ?? 0);
    } catch (error) {
      logger.error('Database health check failed', error);
    }

    // V8 keeps heapTotal just above heapUsed, making heapUsed/heapTotal ~95% on healthy idle servers;
    // evaluate process RSS against a realistic 1.5 GiB ceiling instead.
    const memUsage = process.memoryUsage();
    const rssMb = Math.round(memUsage.rss / 1024 / 1024);
    checks.memory = rssMb <= MAX_HEALTHY_RSS_MB;

    const loops = getLoopHeartbeats();
    const gradingActive = Math.max(activeGradingCount(), dbGradingQueuedOrRunning);
    const proxmoxConfigured = Boolean(settings().host);
    const allHealthy = Object.values(checks).every((v) => v === true);

    res.status(allHealthy ? 200 : 503).json({
      status: allHealthy ? 'healthy' : 'degraded',
      checks,
      rssMb,
      proxmoxConfigured,
      outboxQueued,
      gradingActive,
      loops,
      details: {
        uptime: process.uptime(),
        rssMb,
        proxmoxConfigured,
        outboxQueued,
        gradingActive,
        loops,
        memory: {
          rssMb,
          rss: rssMb,
          maxHealthyRssMb: MAX_HEALTHY_RSS_MB,
          heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024),
          heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024),
          external: Math.round(memUsage.external / 1024 / 1024),
          unit: 'MB',
        },
        version: process.version,
        platform: process.platform,
      },
    });
  } catch (error) {
    logger.error('Detailed health check failed', error);
    res.status(503).json({
      status: 'unhealthy',
      error: 'Health check failed',
    });
  }
});
