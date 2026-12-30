import crypto from 'crypto';
import { Transaction, ITransaction } from '../models/Transaction';
import { User, IUser } from '../models/User';
import { Wallet } from '../models/Wallet';
import { Session } from '../models/Session';
import { ContractService } from './ContractService';
import { FiatProviderService, VirtualAccountDetails } from './FiatProviderService';
import { WhatsAppService } from './WhatsAppService';
import { parseAmount, toBaseUnits } from '../utils/money';
import logger from '../utils/logger';

// ── Types ─────────────────────────────────────────────────────────────────────

/** Result of initiating a deposit conversationally. */
export interface InitiatedDeposit {
  transaction: ITransaction;
  virtualAccount: VirtualAccountDetails;
}

/** Terminal outcome of a deposit after provider confirmation or failure. */
export type DepositOutcome = 'CONFIRMED' | 'FAILED' | 'IGNORED';

/** Result of attempting the on-chain USDC credit for a deposit. */
export type CreditResult =
  | { kind: 'CREDITED'; paymentRef: string }
  | { kind: 'SKIPPED' }
  | { kind: 'ERROR'; message: string };

// ── Constants ─────────────────────────────────────────────────────────────────

/** Prefix for deposit references stored in `transactions.referenceId`. */
const DEPOSIT_REF_PREFIX = 'dep_';

/** How often the timeout sweeper runs (ms). */
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;

/** Upper bound on deposits handled per sweeper pass. */
const SWEEP_BATCH_LIMIT = 100;

// ── Service ───────────────────────────────────────────────────────────────────

/**
 * DepositService
 *
 * Owns the bank-to-wallet deposit lifecycle described in
 * docs/payment-flows.md (Flow 4):
 *
 *   DEPOSIT state in WhatsApp
 *     └─► initiateDeposit — validates the amount, creates a PENDING
 *                          transaction, provisions a virtual account
 *     └─► provider webhook (confirm / fail) — credits USDC on-chain when
 *                          configured, notifies the user, closes the record
 *     └─► sweepExpiredDeposits — fails PENDING deposits whose virtual
 *                          account lifetime has passed and notifies the user
 *
 * Conversation state is cleaned up (reset to REGISTERED) at every terminal
 * outcome so a user is never left stuck inside the DEPOSIT state.
 */
export class DepositService {
  private readonly fiatProvider = new FiatProviderService();
  private whatsApp?: WhatsAppService;
  private contractService?: ContractService;

  /** Deposit amount ceiling applied by `parseAmount`. */
  private get maxAmount(): number {
    const max = Number(process.env.MAX_DEPOSIT_AMOUNT ?? 100_000);
    return Number.isFinite(max) && max > 0 ? max : 100_000;
  }

  /** Lifetime of a virtual account / PENDING deposit, in milliseconds. */
  private get depositTimeoutMs(): number {
    const hours = Number(process.env.DEPOSIT_TIMEOUT_HOURS ?? 24);
    return Number.isFinite(hours) && hours > 0
      ? hours * 60 * 60 * 1000
      : 24 * 60 * 60 * 1000;
  }

  /**
   * Validate the user-supplied amount and open a deposit.
   *
   * Creates the MongoDB transaction record with status PENDING before any
   * external call is made, so every deposit attempt is auditable even if
   * provisioning the virtual account fails.
   *
   * @throws {InvalidAmountError} from `parseAmount` when the amount is zero,
   *         negative, non-numeric, over-precise, or above the configured
   *         maximum. The Message Handler catches this class specifically and
   *         re-prompts the user.
   */
  async initiateDeposit(
    user: IUser,
    rawAmount: string
  ): Promise<InitiatedDeposit> {
    const amount = parseAmount(rawAmount, { max: this.maxAmount });
    const reference = `${DEPOSIT_REF_PREFIX}${crypto.randomBytes(8).toString('hex')}`;

    logger.info('DepositService.initiateDeposit', {
      reference,
      amount,
      userId: user._id.toString(),
    });

    const transaction = await Transaction.create({
      referenceId: reference,
      type: 'deposit',
      status: 'PENDING',
      fromUser: user._id,
      amount,
      currency: 'USDC',
    });

    try {
      const virtualAccount = await this.fiatProvider.createVirtualAccount({
        reference,
        amount,
        accountName: `${user.firstName} ${user.lastName}`.trim(),
        userId: user._id.toString(),
      });

      // Persist the virtual account details on the transaction so support
      // can reconcile a transfer against exactly what was shown to the user.
      transaction.bankDetails = {
        accountNumber: virtualAccount.accountNumber,
        bankCode: virtualAccount.bankCode,
        accountName: virtualAccount.accountName,
      };
      await transaction.save();

      return { transaction, virtualAccount };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      transaction.status = 'FAILED';
      transaction.errorMessage = `Virtual account provisioning failed: ${reason}`;
      await transaction.save();
      throw err;
    }
  }

  /**
   * Handle a fiat provider confirmation webhook for one deposit.
   *
   * Credits USDC to the user's Stellar wallet when on-chain credit is
   * configured, marks the transaction CONFIRMED, notifies the user, and
   * resets any lingering DEPOSIT conversation state.
   *
   * @returns The terminal outcome, or `'IGNORED'` when the webhook does not
   *          reference an open PENDING deposit (unknown reference or
   *          duplicate delivery of an already-terminal one).
   */
  async confirmDeposit(reference: string): Promise<DepositOutcome> {
    const transaction = await this.findOpenDeposit(reference);
    if (!transaction) return 'IGNORED';

    const user = await User.findById(transaction.fromUser);
    if (!user) {
      await this.failDepositRecord(
        transaction,
        'Owning user record no longer exists'
      );
      return 'FAILED';
    }

    const wallet = await Wallet.findOne({
      userId: transaction.fromUser?.toString(),
    });

    const credit = await this.creditOnChain(
      wallet?.stellarPublicKey,
      transaction.amount
    );

    if (credit.kind === 'ERROR') {
      await this.failDepositRecord(
        transaction,
        `On-chain USDC credit failed: ${credit.message}`
      );
      await this.notifyDepositFailed(user.whatsappNumber, transaction);
      await this.resetConversationState(user.whatsappNumber);
      return 'FAILED';
    }

    transaction.status = 'CONFIRMED';
    if (credit.kind === 'CREDITED') {
      transaction.contractPaymentRef = credit.paymentRef;
    }
    await transaction.save();

    logger.info('DepositService.confirmDeposit confirmed', {
      reference,
      contractPaymentRef: credit.kind === 'CREDITED' ? credit.paymentRef : null,
    });

    await this.notifyDepositConfirmed(user.whatsappNumber, transaction);
    await this.resetConversationState(user.whatsappNumber);
    return 'CONFIRMED';
  }

  /**
   * Handle a fiat provider failure webhook (or a timeout swept by
   * {@link sweepExpiredDeposits}) for one deposit.
   */
  async failDeposit(
    reference: string,
    reason: string
  ): Promise<DepositOutcome> {
    const transaction = await this.findOpenDeposit(reference);
    if (!transaction) return 'IGNORED';

    const user = await User.findById(transaction.fromUser);

    await this.failDepositRecord(transaction, reason);

    if (user) {
      await this.notifyDepositFailed(user.whatsappNumber, transaction);
      await this.resetConversationState(user.whatsappNumber);
    }
    return 'FAILED';
  }

  /**
   * Fail every PENDING deposit whose virtual account lifetime has expired.
   *
   * Called on an interval from index.ts. Each timed-out deposit is failed
   * and its user notified with the deposit failure template.
   *
   * @returns How many deposits were failed by this pass.
   */
  async sweepExpiredDeposits(): Promise<number> {
    const cutoff = new Date(Date.now() - this.depositTimeoutMs);

    const expired = await Transaction.find({
      type: 'deposit',
      status: 'PENDING',
      createdAt: { $lt: cutoff },
    }).limit(SWEEP_BATCH_LIMIT);

    for (const transaction of expired) {
      await this.failDeposit(
        transaction.referenceId,
        'Deposit timed out — funds were not received before the virtual account expired'
      );
    }

    if (expired.length > 0) {
      logger.warn('DepositService.sweepExpiredDeposits failed stale deposits', {
        count: expired.length,
      });
    }
    return expired.length;
  }

  /** Start the periodic sweeper; index.ts clears the handle on shutdown. */
  startSweeper(): NodeJS.Timeout {
    return setInterval(() => {
      this.sweepExpiredDeposits().catch((err: unknown) => {
        logger.error('DepositService.sweepExpiredDeposits crashed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, SWEEP_INTERVAL_MS);
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  /** Locate a PENDING deposit transaction by reference, if any. */
  private async findOpenDeposit(
    reference: string
  ): Promise<ITransaction | null> {
    const transaction = await Transaction.findOne({
      referenceId: reference,
      type: 'deposit',
    });

    if (!transaction) {
      logger.warn('DepositService: unknown deposit reference', { reference });
      return null;
    }

    if (transaction.status !== 'PENDING') {
      // Idempotent replay of an already-processed webhook — nothing to do.
      logger.info('DepositService: reference already terminal — ignoring', {
        reference,
        status: transaction.status,
      });
      return null;
    }

    return transaction;
  }

  /** Persist a FAILED status with the reason. */
  private async failDepositRecord(
    transaction: ITransaction,
    reason: string
  ): Promise<void> {
    transaction.status = 'FAILED';
    transaction.errorMessage = reason;
    await transaction.save();
    logger.warn('DepositService: deposit failed', {
      reference: transaction.referenceId,
      reason,
    });
  }

  /**
   * Credit USDC to the user's wallet through the Payment Contract's `pay`
   * function, moving funds from the operator treasury address configured
   * via `STELLAR_PUBLIC_KEY`.
   *
   * Returns:
   *   CREDITED — the transfer confirmed; the hex payment reference is
   *              persisted on the transaction.
   *   SKIPPED  — on-chain credit is not configured (mock/testnet mode);
   *              the reason is logged and the deposit still confirms.
   *   ERROR    — the on-chain transfer was attempted and failed; the
   *              caller fails the deposit and notifies the user.
   */
  private async creditOnChain(
    stellarPublicKey: string | undefined,
    amount: string
  ): Promise<CreditResult> {
    const token = process.env.STELLAR_USDC_CONTRACT_ADDRESS;
    const treasury = process.env.STELLAR_PUBLIC_KEY;

    if (!token || !treasury || !stellarPublicKey) {
      logger.warn(
        'DepositService: on-chain USDC credit skipped — STELLAR_USDC_CONTRACT_ADDRESS, STELLAR_PUBLIC_KEY, or a user wallet is not configured',
        { amount }
      );
      return { kind: 'SKIPPED' };
    }

    try {
      if (!this.contractService) {
        this.contractService = new ContractService();
      }

      const paymentRef = await this.contractService.pay(
        treasury,
        stellarPublicKey,
        token,
        toBaseUnits(amount)
      );

      logger.info('DepositService: USDC credited on-chain', {
        paymentRef,
        amount,
        to: stellarPublicKey,
      });
      return { kind: 'CREDITED', paymentRef };
    } catch (err) {
      return {
        kind: 'ERROR',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Lazily construct the WhatsApp client; missing env yields undefined. */
  private getWhatsApp(): WhatsAppService | undefined {
    if (this.whatsApp) return this.whatsApp;
    try {
      this.whatsApp = new WhatsAppService();
      return this.whatsApp;
    } catch (err) {
      logger.error('DepositService: WhatsApp client unavailable', {
        error: err instanceof Error ? err.message : String(err),
      });
      return undefined;
    }
  }

  private async notifyDepositConfirmed(
    to: string,
    transaction: ITransaction
  ): Promise<void> {
    const whatsApp = this.getWhatsApp();
    if (!whatsApp) return;
    try {
      await whatsApp.sendDepositConfirmed(to, {
        amount: transaction.amount,
        currency: transaction.currency,
        reference: transaction.referenceId,
      });
    } catch (err) {
      logger.error('DepositService: failed to send confirmation notice', {
        reference: transaction.referenceId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async notifyDepositFailed(
    to: string,
    transaction: ITransaction
  ): Promise<void> {
    const whatsApp = this.getWhatsApp();
    if (!whatsApp) return;
    try {
      await whatsApp.sendDepositFailed(to, {
        amount: transaction.amount,
        currency: transaction.currency,
        reference: transaction.referenceId,
      });
    } catch (err) {
      logger.error('DepositService: failed to send failure notice', {
        reference: transaction.referenceId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Reset a user's conversation state if they are still parked in the
   * DEPOSIT state. The pending deposit outcome lives on the transaction
   * record, not the session, so the session may always return to the menu.
   */
  private async resetConversationState(
    whatsappNumber: string
  ): Promise<void> {
    try {
      const session = await Session.findOne({ whatsappNumber });
      if (session && session.state === 'DEPOSIT') {
        session.state = 'REGISTERED';
        session.context = {};
        session.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        await session.save();
      }
    } catch (err) {
      logger.error('DepositService: failed to reset conversation state', {
        whatsappNumber,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
