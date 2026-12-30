import { Request, Response } from 'express';
import { FiatProviderService } from '../services/FiatProviderService';
import { DepositService } from '../services/DepositService';
import logger from '../utils/logger';

/**
 * FiatWebhookHandler
 *
 * Receives deposit outcome callbacks from the fiat provider.
 *
 * POST /webhook/fiat — body:
 *   {
 *     "event": "deposit.confirmed" | "deposit.failed",
 *     "reference": "dep_1a2b3c…",
 *     "reason": "optional failure reason"
 *   }
 *
 * The payload is signed with the shared secret configured in
 * FIAT_PROVIDER_WEBHOOK_SECRET; the signature arrives in the
 * `X-Fiat-Signature` header as `sha256=<hex>` over the raw request bytes.
 */
export class FiatWebhookHandler {
  private readonly fiatProvider = new FiatProviderService();
  private readonly depositService = new DepositService();

  async handle(req: Request, res: Response): Promise<void> {
    const signature = req.headers['x-fiat-signature'] as string | undefined;

    if (!this.fiatProvider.verifyWebhookSignature(req.rawBody, signature)) {
      logger.warn('Invalid fiat webhook signature');
      res.sendStatus(401);
      return;
    }

    // Acknowledge immediately so the provider does not retry; the deposit
    // is resolved asynchronously.
    res.sendStatus(200);

    try {
      const body = req.body as FiatWebhookBody;
      const reference = typeof body?.reference === 'string' ? body.reference : '';
      const event = typeof body?.event === 'string' ? body.event : '';
      const reason =
        typeof body?.reason === 'string' ? body.reason : 'Fiat provider reported a failed deposit';

      if (!reference || !event) {
        logger.warn('Fiat webhook payload missing event or reference', {
          event,
        });
        return;
      }

      switch (event) {
        case 'deposit.confirmed': {
          const outcome = await this.depositService.confirmDeposit(reference);
          logger.info('Fiat webhook processed', { reference, event, outcome });
          return;
        }
        case 'deposit.failed': {
          const outcome = await this.depositService.failDeposit(reference, reason);
          logger.info('Fiat webhook processed', { reference, event, outcome });
          return;
        }
        default:
          logger.info('Fiat webhook ignored — unknown event', {
            reference,
            event,
          });
      }
    } catch (error) {
      logger.error('Error processing fiat webhook payload', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/** Shape of the fiat provider's deposit outcome webhook payload. */
interface FiatWebhookBody {
  event?: unknown;
  reference?: unknown;
  reason?: unknown;
}
