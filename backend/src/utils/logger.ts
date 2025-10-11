import pino from 'pino';
import { config } from '../config/index.js';

const baseLogger = pino({
  level: config.logLevel,
  transport: config.nodeEnv === 'development' ? {
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: 'SYS:standard',
      ignore: 'pid,hostname'
    }
  } : undefined,
  formatters: {
    level: (label) => {
      return { level: label };
    }
  }
});

// Wrapper to handle error logging with proper types
export const logger = {
  info: baseLogger.info.bind(baseLogger),
  warn: baseLogger.warn.bind(baseLogger),
  debug: baseLogger.debug.bind(baseLogger),
  error: (message: string, error?: unknown) => {
    if (error) {
      baseLogger.error({ err: error }, message);
    } else {
      baseLogger.error(message);
    }
  }
};

