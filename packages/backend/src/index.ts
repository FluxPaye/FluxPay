import 'dotenv/config';
import express from 'express';
import { connectDatabase } from './config/database';
import { WebhookHandler } from './handlers/WebhookHandler';
import { FiatWebhookHandler } from './handlers/FiatWebhookHandler';
import { DepositService } from './services/DepositService';
import logger from './utils/logger';

const app = express();
const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

// Parse JSON bodies. Keep raw body available for signature verification.
app.use(
  express.json({
    verify: (req: express.Request & { rawBody?: Buffer }, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);

// ── Health check ────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ── WhatsApp webhook ─────────────────────────────────────────────────────────

const webhookHandler = new WebhookHandler();

app.get('/webhook', (req, res) => webhookHandler.verify(req, res));
app.post('/webhook', (req, res) => webhookHandler.handle(req, res));

// ── Fiat provider webhook ────────────────────────────────────────────────────

const fiatWebhookHandler = new FiatWebhookHandler();
const depositService = new DepositService();

app.post('/webhook/fiat', (req, res) => fiatWebhookHandler.handle(req, res));

// ── Start ────────────────────────────────────────────────────────────────────

async function start(): Promise<void> {
  try {
    await connectDatabase();
    app.listen(port, () => {
      logger.info(`FluxPay backend listening on port ${port}`);
    });

    // Fail PENDING deposits whose virtual account lifetime has passed and
    // notify their users. Runs every 5 minutes.
    const sweeper = depositService.startSweeper();

    process.on('SIGTERM', () => {
      logger.info('SIGTERM received — shutting down');
      clearInterval(sweeper);
      process.exit(0);
    });
  } catch (error) {
    logger.error('Failed to start server', { error });
    process.exit(1);
  }
}

start();
