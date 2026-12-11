import path from 'path';
import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';

// ── Environment ───────────────────────────────────────────────────────────────

const isProduction = process.env.NODE_ENV === 'production';
const logLevel = process.env.LOG_LEVEL ?? 'info';

// ── Shared formats ────────────────────────────────────────────────────────────

/**
 * Base format applied to every transport.
 * - timestamp: ISO-8601 field on every log entry
 * - errors:    captures the full stack when an Error object is logged
 */
const baseFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
);

// ── Console transport ─────────────────────────────────────────────────────────

/**
 * Development: colourised, single-line simple format for readability.
 * Production:  JSON for log aggregators (Datadog, CloudWatch, etc.).
 */
const consoleTransport = new winston.transports.Console({
  format: isProduction
    ? winston.format.combine(baseFormat, winston.format.json())
    : winston.format.combine(
        baseFormat,
        winston.format.colorize({ all: true }),
        winston.format.simple(),
      ),
});

// ── File transports (production only) ────────────────────────────────────────

/**
 * Log directory is relative to the package root (packages/backend/logs/).
 * DailyRotateFile creates it automatically if it does not exist.
 */
const LOG_DIR = path.resolve(__dirname, '..', '..', 'logs');

const ROTATION_OPTIONS = {
  dirname: LOG_DIR,
  datePattern: 'YYYY-MM-DD',
  zippedArchive: true,
  maxSize: '20m',
  maxFiles: '14d', // retain 14 days of rotated files
  format: winston.format.combine(baseFormat, winston.format.json()),
} as const;

/** Errors only — fast path for alerting on critical failures. */
const errorFileTransport = new DailyRotateFile({
  ...ROTATION_OPTIONS,
  filename: 'error-%DATE%.log',
  level: 'error',
});

/** All levels — full audit trail for debugging payment and security events. */
const combinedFileTransport = new DailyRotateFile({
  ...ROTATION_OPTIONS,
  filename: 'combined-%DATE%.log',
});

// ── Logger instance ───────────────────────────────────────────────────────────

/**
 * Singleton Winston logger used throughout the application.
 *
 * - Log level is controlled by `process.env.LOG_LEVEL` (default: `'info'`).
 * - In development the console output is colourised and human-readable.
 * - In production the console emits JSON and two rotating file transports are
 *   added: `logs/error-YYYY-MM-DD.log` (errors only) and
 *   `logs/combined-YYYY-MM-DD.log` (all levels).
 * - Files rotate daily, are gzip-compressed after rotation, capped at 20 MB
 *   per file, and retained for 14 days.
 */
const logger = winston.createLogger({
  level: logLevel,
  transports: isProduction
    ? [consoleTransport, errorFileTransport, combinedFileTransport]
    : [consoleTransport],
});

export default logger;
