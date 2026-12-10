import { Request, Response } from 'express';
import crypto from 'crypto';
import logger from '../utils/logger';
import { MessageHandler } from './MessageHandler';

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
   */
  private verifySignature(req: Request): boolean {
    const appSecret = process.env.WHATSAPP_APP_SECRET;
    if (!appSecret) {
      // Skip verification if secret is not configured (development only).
      logger.warn('WHATSAPP_APP_SECRET not set — skipping signature verification');
      return true;
    }

    const signature = req.headers['x-hub-signature-256'] as string | undefined;
    if (!signature) return false;

    const expected =
      'sha256=' +
      crypto
        .createHmac('sha256', appSecret)
        .update(JSON.stringify(req.body))
        .digest('hex');

    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  }
}
