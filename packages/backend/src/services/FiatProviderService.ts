import axios from 'axios';
import crypto from 'crypto';
import logger from '../utils/logger';

// ── Types ─────────────────────────────────────────────────────────────────────

/** Virtual bank account a user transfers fiat into for a deposit. */
export interface VirtualAccountDetails {
  /** Display name of the bank holding the virtual account. */
  bankName: string;
  /** Provider/bank routing code shown next to the account number. */
  bankCode: string;
  /** Account holder name the transfer must match. */
  accountName: string;
  /** The virtual account number itself. */
  accountNumber: string;
  /** FluxPay deposit reference the transfer is reconciled against. */
  reference: string;
  /** When the virtual account stops accepting transfers. */
  expiresAt: Date;
}

/** Parameters needed to provision a virtual account for one deposit. */
export interface VirtualAccountRequest {
  /** FluxPay deposit reference (`dep_…`). */
  reference: string;
  /** Canonical decimal amount string, e.g. `"100.00"`. */
  amount: string;
  /** Account holder name (the user's display name). */
  accountName: string;
  /** FluxPay user id — used by the provider as the customer reference. */
  userId: string;
}

// ── Service ───────────────────────────────────────────────────────────────────

/**
 * FiatProviderService
 *
 * Provisions the virtual bank accounts users transfer fiat into for a
 * deposit, and verifies the signature on the provider's confirmation
 * webhooks.
 *
 * Two modes of operation:
 *
 *  - Provider mode — `FIAT_PROVIDER_API_URL` and `FIAT_PROVIDER_API_KEY`
 *    are set: deposit intents are created through the provider's HTTP API.
 *  - Mock mode — no provider is configured (local development and the
 *    Stellar testnet): deterministic virtual account details are generated
 *    locally so the full conversation flow can be exercised end to end.
 *
 * Environment variables consumed:
 *   FIAT_PROVIDER_API_URL        — provider base URL
 *   FIAT_PROVIDER_API_KEY        — bearer token for the provider API
 *   FIAT_PROVIDER_WEBHOOK_SECRET — shared secret for X-Fiat-Signature
 *   DEPOSIT_TIMEOUT_HOURS         — virtual account lifetime (default 24)
 */
export class FiatProviderService {
  private readonly apiUrl?: string;
  private readonly apiKey?: string;
  private readonly webhookSecret?: string;
  private readonly timeoutMs: number;

  constructor() {
    this.apiUrl = process.env.FIAT_PROVIDER_API_URL;
    this.apiKey = process.env.FIAT_PROVIDER_API_KEY;
    this.webhookSecret = process.env.FIAT_PROVIDER_WEBHOOK_SECRET;

    const timeoutHours = Number(process.env.DEPOSIT_TIMEOUT_HOURS ?? 24);
    this.timeoutMs =
      Number.isFinite(timeoutHours) && timeoutHours > 0
        ? timeoutHours * 60 * 60 * 1000
        : 24 * 60 * 60 * 1000;
  }

  /**
   * Provision a virtual bank account for a deposit and return the details
   * shown to the user.
   *
   * @throws When provider mode is active and the provider rejects the
   *         request or returns an incomplete payload.
   */
  async createVirtualAccount(
    request: VirtualAccountRequest
  ): Promise<VirtualAccountDetails> {
    if (this.apiUrl && this.apiKey) {
      return this.createVirtualAccountViaProvider(request);
    }

    logger.warn(
      'FiatProviderService: no fiat provider configured — issuing mock virtual account details',
      { reference: request.reference }
    );

    return this.createMockVirtualAccount(request);
  }

  /**
   * Verify the `X-Fiat-Signature` header on an inbound provider webhook.
   *
   * The signature is `sha256=<hex>` computed over the raw request bytes
   * with the shared webhook secret — the same scheme Meta uses for
   * `X-Hub-Signature-256`. When no secret is configured, verification is
   * skipped with a warning so local development works without one.
   */
  verifyWebhookSignature(rawBody: Buffer | undefined, signature: string | undefined): boolean {
    if (!this.webhookSecret) {
      logger.warn('FIAT_PROVIDER_WEBHOOK_SECRET not set — skipping fiat webhook signature verification');
      return true;
    }

    if (!signature || !rawBody) return false;

    const expected =
      'sha256=' +
      crypto.createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');

    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expected);

    // timingSafeEqual throws on length mismatch; check first. The expected
    // digest length is constant, so this is not a timing oracle.
    if (sigBuf.length !== expBuf.length) return false;

    return crypto.timingSafeEqual(sigBuf, expBuf);
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  /**
   * Provider mode: POST a deposit intent to the provider and map the
   * response onto {@link VirtualAccountDetails}.
   */
  private async createVirtualAccountViaProvider(
    request: VirtualAccountRequest
  ): Promise<VirtualAccountDetails> {
    logger.info('FiatProviderService.createVirtualAccount (provider mode)', {
      reference: request.reference,
    });

    const response = await axios.post(
      `${this.apiUrl}/deposits`,
      {
        reference: request.reference,
        amount: request.amount,
        currency: 'USD',
        customer_name: request.accountName,
        customer_ref: request.userId,
      },
      {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 15_000,
      }
    );

    const body = response.data as Record<string, unknown>;

    const accountNumber =
      (body['account_number'] as string | undefined) ??
      (body['accountNumber'] as string | undefined);
    const bankName = body['bank_name'] as string | undefined;
    const bankCode =
      (body['bank_code'] as string | undefined) ??
      (body['bankCode'] as string | undefined);
    const accountName =
      (body['account_name'] as string | undefined) ??
      request.accountName;

    if (!accountNumber || !bankName || !bankCode || !accountName) {
      throw new Error(
        `FiatProviderService.createVirtualAccount: provider response is missing virtual account fields (reference: ${request.reference})`
      );
    }

    const expiresAtRaw = body['expires_at'];
    const expiresAt =
      typeof expiresAtRaw === 'string' || typeof expiresAtRaw === 'number'
        ? new Date(expiresAtRaw)
        : new Date(Date.now() + this.timeoutMs);

    return {
      bankName,
      bankCode,
      accountName,
      accountNumber,
      reference: request.reference,
      expiresAt,
    };
  }

  /**
   * Mock mode: derive a stable 10-digit virtual account number from the
   * user id so repeated deposits from the same user show the same number,
   * mimicking how real providers issue per-customer virtual accounts.
   */
  private createMockVirtualAccount(
    request: VirtualAccountRequest
  ): VirtualAccountDetails {
    const digest = crypto
      .createHash('sha256')
      .update(request.userId)
      .digest('hex');

    const accountNumber = parseInt(digest.slice(0, 12), 16)
      .toString()
      .padEnd(10, '0')
      .slice(0, 10);

    return {
      bankName: 'FluxPay Test Bank',
      bankCode: 'FPAY',
      accountName: request.accountName,
      accountNumber,
      reference: request.reference,
      expiresAt: new Date(Date.now() + this.timeoutMs),
    };
  }
}
