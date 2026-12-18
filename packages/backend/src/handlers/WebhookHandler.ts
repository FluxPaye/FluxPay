import { Request, Response } from 'express';
import crypto from 'crypto';
import logger from '../utils/logger';
import { MessageHandler } from './MessageHandler';

// Express's `verify` callback in index.ts stores the raw request bytes here.
// We augment the global Express namespace so TypeScript knows about it.
declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
    }
  }
}

const messageHandler = new MessageHandler();

/**
 * WebhookHandler
 *
 * Handles incoming HTTP requests from the WhatsApp Business Cloud API.
 *
 * GET  /webhook  — Webhook verification challenge from Meta.
 * POST /webhook  — Inbound message payloads from WhatsApp.
 */
export class WebhookHandler {
  /**
   * Respond to Meta's webhook verification GET request.
   */
  verify(req: Request, res: Response): void {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN) {
      logger.info('Webhook verified');
      res.status(200).send(challenge);
    } else {
      logger.warn('Webhook verification failed', { mode, token });
      res.sendStatus(403);
    }
  }

  /**
   * Process an inbound message payload from Meta.
   * Always responds 200 immediately — processing happens asynchronously.
   */
  async handle(req: Request, res: Response): Promise<void> {
    // Verify the payload signature.
    if (!this.verifySignature(req)) {
      logger.warn('Invalid webhook signature');
      res.sendStatus(401);
      return;
    }

    // Acknowledge immediately so Meta doesn't retry.
    res.sendStatus(200);

    try {
      const body = req.body;
      const entry = body?.entry?.[0];
      const changes = entry?.changes?.[0];
      const value = changes?.value;
      const messages = value?.messages;

      if (!messages || messages.length === 0) {
        // Not a message event (e.g. status update) — ignore.
        return;
      }

      const message = messages[0];
      const from: string = message.from;
      const text: string = message?.text?.body ?? '';

      logger.info('Inbound message received', { from });

      await messageHandler.handle(from, text);
    } catch (error) {
      logger.error('Error processing webhook payload', { error });
    }
  }

  /**
   * Verify the X-Hub-Signature-256 header on the incoming request.
   *
   * The HMAC is computed over the raw request bytes (req.rawBody), not over
   * a re-serialised JSON string.  Re-serialising via JSON.stringify changes
   * key order and whitespace, which produces a different digest and causes
   * every legitimate request to be rejected.
   *
   * req.rawBody is populated by the `verify` callback passed to express.json()
   * in index.ts.
   */
  private verifySignature(req: Request): boolean {
    const appSecret = process.env.WHATSAPP_APP_SECRET;
    if (!appSecret) {
      // Skip verification when the secret is not configured (local dev only).
      logger.warn('WHATSAPP_APP_SECRET not set — skipping signature verification');
      return true;
    }

    const signature = req.headers['x-hub-signature-256'] as string | undefined;
    if (!signature) return false;

    // Reject immediately if the raw body was not captured (should not happen
    // in production, but guards against misconfigured middleware).
    if (!req.rawBody) {
      logger.warn('rawBody not available — cannot verify signature');
      return false;
    }

    const expected =
      'sha256=' +
      crypto
        .createHmac('sha256', appSecret)
        .update(req.rawBody)
        .digest('hex');

    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expected);

    // timingSafeEqual throws when buffers have different lengths, so check
    // that first.  A length mismatch is always a failure; returning false
    // here does not introduce a timing oracle because the secret is not
    // involved in the length comparison.
    if (sigBuf.length !== expBuf.length) return false;

    return crypto.timingSafeEqual(sigBuf, expBuf);
  }
}
