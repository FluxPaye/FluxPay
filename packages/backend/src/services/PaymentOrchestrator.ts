import crypto from 'crypto';
import { Transaction as StellarTransaction, Keypair } from '@stellar/stellar-sdk';
import { Transaction } from '../models/Transaction';
import { User } from '../models/User';
import { ContractService } from './ContractService';
import { WhatsAppService } from './WhatsAppService';
import logger from '../utils/logger';

// ── Constants ─────────────────────────────────────────────────────────────────

/**
 * Number of decimal places used when converting a human-readable USDC/XLM
 * amount to the integer base units expected by the Soroban contract.
 *
 * Stellar tokens typically use 7 decimal places (stroops for XLM; most SACs
 * follow the same convention).  USDC on Stellar also uses 7.
 */
const TOKEN_DECIMALS = 7;

/**
 * Minimum and maximum transfer amounts in human-readable units (e.g. USD).
 * Override with PAYMENT_MIN_AMOUNT / PAYMENT_MAX_AMOUNT env vars.
 */
const DEFAULT_MIN_AMOUNT = 0.01;
const DEFAULT_MAX_AMOUNT = 10_000;

// ── Types ─────────────────────────────────────────────────────────────────────

export interface SendMoneyParams {
  /** E.164 WhatsApp number of the sender. */
  senderWhatsapp: string;
  /** Stellar G-address of the sender. */
  fromStellarAddress: string;
  /** Stellar G-address of the recipient. */
  toStellarAddress: string;
  /** MongoDB ObjectId string of the sender User document. */
  fromUserId: string;
  /** MongoDB ObjectId string of the recipient User document. */
  toUserId: string;
  /** Transfer amount as a human-readable decimal string, e.g. "20.00". */
  amount: string;
  /** Currency/asset code, e.g. "USDC". */
  currency: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Convert a human-readable decimal amount string to the integer base-unit
 * representation expected by Soroban (bigint).
 *
 * e.g. "20.50" with TOKEN_DECIMALS=7 → 205_000_000n
 */
export function toBaseUnits(amountStr: string, decimals = TOKEN_DECIMALS): bigint {
  const [intPart, fracPart = ''] = amountStr.split('.');
  const paddedFrac = fracPart.padEnd(decimals, '0').slice(0, decimals);
  return BigInt(intPart + paddedFrac);
}

/**
 * Parse a user-supplied amount string such as "20 USDC", "20.50 XLM", or
 * just "20".  Returns `{ amount, currency }` or `null` on parse failure.
 *
 * Supported currencies are USDC and XLM.  Currency defaults to USDC when
 * omitted.
 */
export function parseAmountInput(
  input: string,
): { amount: string; currency: string } | null {
  const trimmed = input.trim();

  // Accept "$20", "20", "20.50", "20 USDC", "20.50 XLM", "20usdc", etc.
  const match = trimmed.match(
    /^\$?(\d{1,10}(?:\.\d{1,7})?)\s*([A-Za-z]{0,4})$/,
  );
  if (!match) return null;

  const amount = match[1];
  const rawCurrency = (match[2] || 'USDC').toUpperCase();

  if (!['USDC', 'XLM'].includes(rawCurrency)) return null;

  return { amount, currency: rawCurrency };
}

/**
 * Validate that the numeric amount is within the configured bounds.
 * Returns an error string, or null if valid.
 */
export function validateAmountBounds(amount: string): string | null {
  const minAmount =
    parseFloat(process.env.PAYMENT_MIN_AMOUNT ?? String(DEFAULT_MIN_AMOUNT));
  const maxAmount =
    parseFloat(process.env.PAYMENT_MAX_AMOUNT ?? String(DEFAULT_MAX_AMOUNT));

  const value = parseFloat(amount);
  if (isNaN(value) || value <= 0) return 'Amount must be a positive number.';
  if (value < minAmount) return `Minimum transfer amount is ${minAmount}.`;
  if (value > maxAmount) return `Maximum transfer amount is ${maxAmount.toLocaleString()}.`;
  return null;
}

/**
 * Return the token contract address for the given currency.
 * Falls back to the testnet USDC SAC address when the env var is absent.
 */
function tokenContractAddress(currency: string): string {
  if (currency === 'XLM') {
    // Native XLM uses the native asset contract on Stellar.
    return (
      process.env.XLM_CONTRACT_ADDRESS ??
      'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
    );
  }
  // USDC testnet SAC address (Circle-issued).
  return (
    process.env.USDC_CONTRACT_ADDRESS ??
    'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
  );
}

// ── PaymentOrchestrator ───────────────────────────────────────────────────────

/**
 * PaymentOrchestrator
 *
 * Owns the full lifecycle of a peer-to-peer payment:
 *   1. Creates a PENDING Transaction record (idempotency key assigned here).
 *   2. Calls ContractService.pay() to execute on-chain.
 *   3. Updates the record to CONFIRMED or FAILED.
 *   4. Notifies both parties via WhatsApp.
 *
 * Errors during on-chain execution are caught, persisted as FAILED, and both
 * parties are notified — the method never throws after the PENDING record is
 * created.
 */
export class PaymentOrchestrator {
  private readonly contractService: ContractService;
  private readonly whatsApp: WhatsAppService;

  constructor(contractService: ContractService, whatsApp: WhatsAppService) {
    this.contractService = contractService;
    this.whatsApp = whatsApp;
  }

  /**
   * Execute a peer-to-peer payment end-to-end.
   *
   * @returns The completed Transaction document (status CONFIRMED or FAILED).
   */
  async execute(params: SendMoneyParams): Promise<InstanceType<typeof Transaction>> {
    const {
      senderWhatsapp,
      fromStellarAddress,
      toStellarAddress,
      fromUserId,
      toUserId,
      amount,
      currency,
    } = params;

    // Assign the idempotency reference before any network calls.
    const referenceId = crypto.randomUUID();

    // ── 1. Create PENDING record ─────────────────────────────────────────────
    const txRecord = await Transaction.create({
      referenceId,
      type: 'payment',
      status: 'PENDING',
      fromUser: fromUserId,
      toUser: toUserId,
      fromStellarAddress,
      toStellarAddress,
      amount,
      currency,
    });

    logger.info('Payment record created', {
      referenceId,
      fromUserId,
      toUserId,
      amount,
      currency,
    });

    // ── 2. Submit on-chain ───────────────────────────────────────────────────
    try {
      const tokenAddress = tokenContractAddress(currency);
      const baseUnits = toBaseUnits(amount);

      // Mark as SUBMITTED before hitting the network so a process crash after
      // submission does not leave us blind to an in-flight transaction.
      txRecord.status = 'SUBMITTED';
      await txRecord.save();

      const contractPaymentRef = await this.contractService.pay(
        fromStellarAddress,
        toStellarAddress,
        tokenAddress,
        baseUnits,
      );

      // ── 3a. Confirmed ──────────────────────────────────────────────────────
      txRecord.status = 'CONFIRMED';
      txRecord.contractPaymentRef = contractPaymentRef;
      // The contract reference doubles as the tx hash for display purposes
      // until we plumb through the raw Stellar hash.
      txRecord.stellarTxHash = contractPaymentRef;
      await txRecord.save();

      logger.info('Payment confirmed', {
        referenceId,
        contractPaymentRef,
      });

      // ── 4a. Notify both parties on success ─────────────────────────────────
      await this.notifySuccess(params, contractPaymentRef);
    } catch (err) {
      // ── 3b. Failed ─────────────────────────────────────────────────────────
      const errorMessage =
        err instanceof Error ? err.message : String(err);

      txRecord.status = 'FAILED';
      txRecord.errorMessage = errorMessage;
      await txRecord.save();

      logger.error('Payment failed', { referenceId, error: errorMessage });

      // ── 4b. Notify both parties on failure ─────────────────────────────────
      await this.notifyFailure(params, errorMessage);
    }

    return txRecord;
  }

  // ── Private notification helpers ──────────────────────────────────────────

  private async notifySuccess(
    params: SendMoneyParams,
    contractPaymentRef: string,
  ): Promise<void> {
    const { senderWhatsapp, amount, currency, toUserId } = params;

    // Retrieve recipient's WhatsApp number for the notification.
    const recipient = await User.findById(toUserId).select('whatsappNumber firstName').lean();

    const shortRef = contractPaymentRef.slice(0, 16);

    await this.whatsApp.sendText(
      senderWhatsapp,
      `✅ Sent ${amount} ${currency} successfully!\n\nReference: ${shortRef}\n\nReply with:\n1. Send Money\n2. Deposit\n3. Withdraw`,
    );

    if (recipient?.whatsappNumber) {
      const sender = await User.findOne({ whatsappNumber: senderWhatsapp })
        .select('firstName lastName')
        .lean();
      const senderName =
        sender ? `${sender.firstName} ${sender.lastName}`.trim() : senderWhatsapp;

      await this.whatsApp.sendText(
        recipient.whatsappNumber,
        `💸 You received ${amount} ${currency} from ${senderName}!\n\nReference: ${shortRef}\n\nReply with:\n1. Send Money\n2. Deposit\n3. Withdraw`,
      );
    }
  }

  private async notifyFailure(
    params: SendMoneyParams,
    errorMessage: string,
  ): Promise<void> {
    const { senderWhatsapp, amount, currency, toUserId } = params;

    await this.whatsApp.sendText(
      senderWhatsapp,
      `❌ Your payment of ${amount} ${currency} could not be completed.\n\nReason: ${errorMessage}\n\nPlease try again or contact support.\n\nReply with:\n1. Send Money\n2. Deposit\n3. Withdraw`,
    );

    const recipient = await User.findById(toUserId).select('whatsappNumber').lean();
    if (recipient?.whatsappNumber) {
      await this.whatsApp.sendText(
        recipient.whatsappNumber,
        `⚠️ A payment intended for you could not be completed. The sender has been notified.`,
      );
    }
  }
}
