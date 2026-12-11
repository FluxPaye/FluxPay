import mongoose from 'mongoose';
import logger from '../utils/logger';

// ── Constants ────────────────────────────────────────────────────────────────

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 1_000; // 1 s — doubles each attempt: 1s, 2s, 4s, 8s, 16s

// ── Helpers ──────────────────────────────────────────────────────────────────

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Graceful shutdown ────────────────────────────────────────────────────────

function registerShutdownHandlers(): void {
  async function shutdown(signal: string): Promise<void> {
    logger.info(`Received ${signal} — closing MongoDB connection`);
    try {
      await mongoose.connection.close();
      logger.info('MongoDB connection closed cleanly');
    } catch (err) {
      logger.error('Error while closing MongoDB connection', { err });
    } finally {
      process.exit(0);
    }
  }

  // Register once; multiple calls to connectDatabase should not stack handlers.
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

// ── Connection event listeners ───────────────────────────────────────────────

function attachConnectionListeners(): void {
  const conn = mongoose.connection;

  // Avoid stacking listeners if connectDatabase is called more than once
  // (e.g. in tests that reconnect).
  conn.removeAllListeners('connected');
  conn.removeAllListeners('error');
  conn.removeAllListeners('disconnected');

  conn.on('connected', () =>
    logger.info('MongoDB connected', { host: conn.host, name: conn.name }),
  );

  conn.on('error', (err: Error) =>
    logger.error('MongoDB connection error', { message: err.message }),
  );

  conn.on('disconnected', () =>
    logger.warn('MongoDB disconnected — Mongoose will attempt to reconnect'),
  );
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Establishes a Mongoose connection to MongoDB.
 *
 * Reads the URI from `process.env.MONGODB_URI` and retries up to
 * {@link MAX_ATTEMPTS} times with exponential backoff (1 s, 2 s, 4 s, 8 s,
 * 16 s) before throwing.  Registers SIGINT/SIGTERM handlers for a clean
 * shutdown on the first successful call.
 *
 * @throws {Error} If `MONGODB_URI` is unset or all retry attempts fail.
 */
export async function connectDatabase(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error(
      'MONGODB_URI environment variable is not set. ' +
        'Add it to your .env file or deployment secrets.',
    );
  }

  attachConnectionListeners();
  registerShutdownHandlers();

  let lastError: Error | unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await mongoose.connect(uri, {
        // Let Mongoose handle its own reconnection after the initial connect;
        // our retry loop is only for the first connection at startup.
        serverSelectionTimeoutMS: 5_000,
      });

      logger.info('MongoDB connection established', { attempt });
      return;
    } catch (err) {
      lastError = err;

      const waitMs = BASE_DELAY_MS * Math.pow(2, attempt - 1);
      const message = err instanceof Error ? err.message : String(err);

      if (attempt < MAX_ATTEMPTS) {
        logger.warn('MongoDB connection attempt failed — retrying', {
          attempt,
          maxAttempts: MAX_ATTEMPTS,
          retryInMs: waitMs,
          error: message,
        });
        await delay(waitMs);
      } else {
        logger.warn('MongoDB connection attempt failed — no retries remaining', {
          attempt,
          maxAttempts: MAX_ATTEMPTS,
          error: message,
        });
      }
    }
  }

  const errorMessage =
    lastError instanceof Error ? lastError.message : String(lastError);

  throw new Error(
    `Failed to connect to MongoDB after ${MAX_ATTEMPTS} attempts. ` +
      `Last error: ${errorMessage}`,
  );
}

/**
 * Closes the Mongoose connection explicitly (useful in tests or scripted
 * teardown).  SIGINT/SIGTERM handlers call this automatically.
 */
export async function disconnectDatabase(): Promise<void> {
  await mongoose.connection.close();
  logger.info('MongoDB disconnected gracefully');
}
