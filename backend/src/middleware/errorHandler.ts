import { Request, Response, NextFunction } from 'express';
import { isAxiosError } from 'axios';
import { logger } from '../utils/logger.js';
import { pveError } from '../services/proxmox.js';

export interface CustomError extends Error {
  statusCode?: number;
  code?: string;
}

export function errorHandler(
  err: CustomError,
  req: Request,
  res: Response,
  _next: NextFunction
) {
  logger.error(`Error occurred: ${err.message}`, {
    error: {
      message: err.message,
      stack: err.stack,
      code: err.code
    },
    request: {
      method: req.method,
      path: req.path,
      ip: req.ip
    }
  });

  // A Proxmox call that Proxmox refused: pass its reason on instead of a bare 500.
  const fromProxmox = isAxiosError(err) && err.response;
  const statusCode = fromProxmox ? 502 : err.statusCode || 500;
  const message = fromProxmox ? `Proxmox refused: ${pveError(err)}` : err.message || 'Internal Server Error';

  res.status(statusCode).json({
    error: {
      message,
      code: err.code,
      status: statusCode
    }
  });
}

