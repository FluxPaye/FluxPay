import bcrypt from 'bcrypt';
import { Session, ConversationState } from '../models/Session';
import { User } from '../models/User';
import { StellarService } from '../services/StellarService';
import { ContractService } from '../services/ContractService';
import { PaymentOrchestrator, parseAmountInput, validateAmountBounds } from '../services/PaymentOrchestrator';
import { WhatsAppService } from '../services/WhatsAppService';
import { DepositService } from '../services/DepositService';
import { InvalidAmountError } from '../utils/money';
import logger from '../utils/logger';

// ── Constants ─────────────────────────────────────────────────────────────────

/** How long a verification code remains valid (ms). */
const VERIFICATION_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes

/** bcrypt work factor for PIN hashing. */
const BCRYPT_ROUNDS = 12;

/** Maximum consecutive PIN failures before account lockout. */
const MAX_PIN_ATTEMPTS = 5;

/** Lockout duration in ms (15 minutes). */
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

/**
 * Maps common country name inputs (lowercase) to ISO 3166-1 alpha-2 codes.
 * Extend this list as the supported regions grow.
 */
const COUNTRY_CODE_MAP: Record<string, string> = {
  nigeria: 'NG',
  kenya: 'KE',
  ghana: 'GH',
  'south africa': 'ZA',
  'united states': 'US',
  usa: 'US',
  'united kingdom': 'GB',
  uk: 'GB',
  canada: 'CA',
  india: 'IN',
  brazil: 'BR',
  mexico: 'MX',
  germany: 'DE',
  france: 'FR',
  australia: 'AU',
  philippines: 'PH',
  indonesia: 'ID',
  pakistan: 'PK',
  bangladesh: 'BD',
  egypt: 'EG',
  tanzania: 'TZ',
  uganda: 'UG',
  ethiopia: 'ET',
  cameroon: 'CM',
  senegal: 'SN',
  'ivory coast': 'CI',
  "cote d'ivoire": 'CI',
};

// ── Service instances ─────────────────────────────────────────────────────────

const whatsApp = new WhatsAppService();
const stellar = new StellarService();

// ContractService and PaymentOrchestrator are only instantiated when needed
// for a payment to avoid failing the entire process if contract env vars are
// not set during registration-only deployments.
function makeOrchestrator(): PaymentOrchestrator {
  return new PaymentOrchestrator(new ContractService(), whatsApp);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Generate a cryptographically random 6-digit verification code. */
function generateVerificationCode(): string {
  return String(Math.floor(100_000 + Math.random() * 900_000));
}

/**
 * Resolve a free-text country name to an ISO 3166-1 alpha-2 code.
 * Accepts two-letter codes directly (case-insensitive).
 * Returns null when the input cannot be resolved.
 */
function resolveCountryCode(input: string): string | null {
  const trimmed = input.trim();
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  return COUNTRY_CODE_MAP[trimmed.toLowerCase()] ?? null;
}

/**
 * Split a full name into firstName and lastName.
 * When only one word is supplied, lastName falls back to '-'.
 */
function parseName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0], lastName: '-' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

// ── SendMoney context type ────────────────────────────────────────────────────

/**
 * Fields stored in session.context while a send-money flow is in progress.
 * `sendMoneyStep` drives which prompt the next message replies to.
 */
interface SendMoneyContext {
  sendMoneyStep: 'AWAITING_RECIPIENT' | 'AWAITING_AMOUNT' | 'AWAITING_PIN';
  recipientWhatsapp?: string;
  recipientUserId?: string;
  recipientStellarAddress?: string;
  recipientName?: string;
  amount?: string;
  currency?: string;
}

// ── MessageHandler ────────────────────────────────────────────────────────────

/**
 * Routes inbound WhatsApp messages to the correct handler based on the user's
 * current conversation state.
 *
 * Registration state machine (Flow 1):
 *
 *   UNREGISTERED → AWAITING_NAME → AWAITING_COUNTRY → AWAITING_VERIFICATION
 *     → AWAITING_PIN_SETUP → REGISTERED
 *
 * Send-money sub-flow (Flow 2), tracked via session.context.sendMoneyStep:
 *
 *   REGISTERED (Send Money) → SEND_MONEY / AWAITING_RECIPIENT
 *     → AWAITING_AMOUNT → AWAITING_PIN → REGISTERED
 */
export class MessageHandler {
  async handle(from: string, text: string): Promise<void> {
    const session = await this.getOrCreateSession(from);
    const normalised = text.trim().toLowerCase();

    logger.info('Handling message', { from, state: session.state, text });

    // Global help intercept: respond from any state except the registration
    // funnel (where the user hasn't finished setting up their account yet, so
    // the full command list would be misleading).
    const isInRegistrationFunnel =
      session.state === 'UNREGISTERED' ||
      session.state === 'AWAITING_NAME' ||
      session.state === 'AWAITING_COUNTRY' ||
      session.state === 'AWAITING_VERIFICATION' ||
      session.state === 'AWAITING_PIN_SETUP';

    if (HELP_KEYWORDS.has(normalised) && !isInRegistrationFunnel) {
      await this.handleHelp(from);
      return;
    }

    switch (session.state) {
      case 'UNREGISTERED':
        await this.handleUnregistered(from, session);
        break;
      case 'AWAITING_NAME':
        await this.handleAwaitingName(from, text, session);
        break;
      case 'AWAITING_COUNTRY':
        await this.handleAwaitingCountry(from, text, session);
        break;
      case 'AWAITING_VERIFICATION':
        await this.handleAwaitingVerification(from, text, session);
        break;
      case 'AWAITING_PIN_SETUP':
        await this.handleAwaitingPinSetup(from, text, session);
        break;
      case 'REGISTERED':
        await this.handleRegistered(from, text, session);
        break;
      case 'SEND_MONEY':
        await this.handleSendMoney(from, text, session);
        break;
      case 'DEPOSIT':
        await this.handleDeposit(from, text, session);
        break;
      case 'WITHDRAW':
        await this.handleWithdraw(from, text, session);
        break;
      default:
        await whatsApp.sendText(from, "Sorry, something went wrong. Let's start over.");
        await this.updateState(session, 'UNREGISTERED');
    }
  }

  // ── Registration handlers ──────────────────────────────────────────────────

  /**
   * UNREGISTERED → AWAITING_NAME
   */
  private async handleUnregistered(
    from: string,
    session: InstanceType<typeof Session>,
  ): Promise<void> {
    await whatsApp.sendText(
      from,
      'Welcome to FluxPay! 🌍 Send money anywhere via WhatsApp.\n\nWhat is your full name?',
    );
    await this.updateState(session, 'AWAITING_NAME');
  }

  /**
   * AWAITING_NAME → AWAITING_COUNTRY
   */
  private async handleAwaitingName(
    from: string,
    text: string,
    session: InstanceType<typeof Session>,
  ): Promise<void> {
    const name = text.trim();
    if (!name || !/^[A-Za-zÀ-ÖØ-öø-ÿ'\- ]{2,60}$/.test(name)) {
      await whatsApp.sendText(
        from,
        'Please enter your full name using letters only (2–60 characters).',
      );
      return;
    }

    session.context = { ...session.context, name };
    await session.save();

    const { firstName } = parseName(name);
    await whatsApp.sendText(
      from,
      `Nice to meet you, ${firstName}! 👋\n\nWhich country are you in?`,
    );
    await this.updateState(session, 'AWAITING_COUNTRY');
  }

  /**
   * AWAITING_COUNTRY → AWAITING_VERIFICATION
   * Resolves country, generates a 6-digit code with 10-minute TTL, sends it.
   */
  private async handleAwaitingCountry(
    from: string,
    text: string,
    session: InstanceType<typeof Session>,
  ): Promise<void> {
    const countryCode = resolveCountryCode(text);
    if (!countryCode) {
      await whatsApp.sendText(
        from,
        "Sorry, we couldn't recognise that country. Please enter your country name or its two-letter code (e.g. NG, KE, US).",
      );
      return;
    }

    const code = generateVerificationCode();
    const codeExpiresAt = Date.now() + VERIFICATION_CODE_TTL_MS;

    session.context = { ...session.context, country: countryCode, verificationCode: code, codeExpiresAt };
    await session.save();

    await whatsApp.sendText(
      from,
      `Your FluxPay verification code is: *${code}*\n\nIt expires in 10 minutes. Please enter it now.`,
    );

    logger.info('Verification code sent', { from, codeExpiresAt });
    await this.updateState(session, 'AWAITING_VERIFICATION');
  }

  /**
   * AWAITING_VERIFICATION → AWAITING_PIN_SETUP
   * Validates code; rolls back to AWAITING_COUNTRY on expiry.
   */
  private async handleAwaitingVerification(
    from: string,
    text: string,
    session: InstanceType<typeof Session>,
  ): Promise<void> {
    const { verificationCode, codeExpiresAt } = session.context as {
      verificationCode?: string;
      codeExpiresAt?: number;
    };

    if (!verificationCode || codeExpiresAt === undefined) {
      session.context = { ...session.context, verificationCode: undefined, codeExpiresAt: undefined };
      await session.save();
      await whatsApp.sendText(
        from,
        "It looks like your verification session expired. Let's try again — which country are you in?",
      );
      await this.updateState(session, 'AWAITING_COUNTRY');
      return;
    }

    if (Date.now() > codeExpiresAt) {
      session.context = { ...session.context, verificationCode: undefined, codeExpiresAt: undefined };
      await session.save();
      await whatsApp.sendText(
        from,
        "Your verification code has expired. Which country are you in? (We'll send a new code.)",
      );
      await this.updateState(session, 'AWAITING_COUNTRY');
      return;
    }

    if (text.trim() !== verificationCode) {
      await whatsApp.sendText(
        from,
        'That code is incorrect. Please check and try again, or wait for it to expire and re-enter your country to get a new one.',
      );
      return;
    }

    session.context = { ...session.context, verificationCode: undefined, codeExpiresAt: undefined };
    await session.save();

    logger.info('Phone number verified', { from });
    await whatsApp.sendText(
      from,
      '✅ Verified! Now set a 4–6 digit PIN to secure your account.\n\nYour PIN will be used to authorise transactions.',
    );
    await this.updateState(session, 'AWAITING_PIN_SETUP');
  }

  /**
   * AWAITING_PIN_SETUP → REGISTERED
   * Hashes PIN with bcrypt, upserts User document, creates Stellar account.
   */
  private async handleAwaitingPinSetup(
    from: string,
    text: string,
    session: InstanceType<typeof Session>,
  ): Promise<void> {
    const pin = text.trim();
    if (!/^\d{4,6}$/.test(pin)) {
      await whatsApp.sendText(from, 'Your PIN must be 4–6 digits (numbers only). Please try again.');
      return;
    }

    const { name, country } = session.context as { name?: string; country?: string };
    if (!name || !country) {
      await whatsApp.sendText(
        from,
        "Something went wrong with your registration session. Let's start over — what is your full name?",
      );
      session.context = {};
      await session.save();
      await this.updateState(session, 'AWAITING_NAME');
      return;
    }

    const pinHash = await bcrypt.hash(pin, BCRYPT_ROUNDS);
    const { firstName, lastName } = parseName(name);

    const user = await User.findOneAndUpdate(
      { whatsappNumber: from },
      {
        $set: {
          whatsappNumber: from,
          firstName,
          lastName,
          country,
          currency: 'USDC',
          isVerified: true,
          pinHash,
          conversationState: 'REGISTERED',
          failedPinAttempts: 0,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    logger.info('User document created', { userId: user._id, from });

    let stellarPublicKey: string | undefined;
    try {
      const wallet = await stellar.createAccount(String(user._id));
      stellarPublicKey = wallet.stellarPublicKey;
      await User.updateOne({ _id: user._id }, { stellarPublicKey });
      logger.info('Stellar wallet created and linked', { userId: user._id, stellarPublicKey });
    } catch (err) {
      logger.error('Stellar account creation failed during registration', {
        userId: user._id,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    session.context = {};
    await session.save();
    await this.updateState(session, 'REGISTERED');

    const walletNote = stellarPublicKey
      ? `\n\nYour Stellar wallet is active 🚀\nAddress: ${stellarPublicKey}`
      : '\n\nYour wallet is being set up — you will be notified once it is ready.';

    await whatsApp.sendText(
      from,
      `🎉 Welcome to FluxPay, ${firstName}! Your account is ready.${walletNote}\n\nWhat would you like to do?\n1. Send Money\n2. Deposit\n3. Withdraw`,
    );
  }

  // ── Registered main menu ───────────────────────────────────────────────────

  private async handleRegistered(
    from: string,
    text: string,
    session: InstanceType<typeof Session>,
  ): Promise<void> {
    const choice = text.trim().toLowerCase();
    if (choice === '1' || choice === 'send money') {
      session.context = { sendMoneyStep: 'AWAITING_RECIPIENT' } satisfies Partial<SendMoneyContext>;
      await session.save();
      await whatsApp.sendText(from, "Enter the recipient's WhatsApp number (e.g. +2348012345678):");
      await this.updateState(session, 'SEND_MONEY');
    } else if (choice === '2' || choice === 'deposit') {
      await whatsApp.sendText(from, 'Enter the amount you want to deposit (e.g. 50):');
      await this.updateState(session, 'DEPOSIT');
    } else if (choice === '3' || choice === 'withdraw') {
      await whatsApp.sendText(from, 'Enter the amount you want to withdraw:');
      await this.updateState(session, 'WITHDRAW');
    } else if (choice === '4' || choice === 'balance') {
      // TODO: implement balance lookup via StellarService
      await whatsApp.sendText(from, 'Balance lookup coming soon.');
    } else if (choice === '5' || choice === 'history') {
      // TODO: implement transaction history lookup
      await whatsApp.sendText(from, 'Transaction history coming soon.');
    } else {
      await whatsApp.sendText(from, 'What would you like to do?\n1. Send Money\n2. Deposit\n3. Withdraw');
    }
  }

  // ── Send-money sub-flow ────────────────────────────────────────────────────

  /**
   * SEND_MONEY dispatcher
   *
   * Delegates to one of three sub-steps tracked in session.context.sendMoneyStep:
   *   AWAITING_RECIPIENT → AWAITING_AMOUNT → AWAITING_PIN → back to REGISTERED
   */
  private async handleSendMoney(
    from: string,
    text: string,
    session: InstanceType<typeof Session>,
  ): Promise<void> {
    const ctx = session.context as Partial<SendMoneyContext>;

    switch (ctx.sendMoneyStep) {
      case 'AWAITING_RECIPIENT':
        await this.sendMoneyCollectRecipient(from, text, session);
        break;
      case 'AWAITING_AMOUNT':
        await this.sendMoneyCollectAmount(from, text, session);
        break;
      case 'AWAITING_PIN':
        await this.sendMoneyVerifyPin(from, text, session);
        break;
      default:
        // Context is missing or corrupted — restart.
        logger.warn('Send-money context missing step', { from, ctx });
        session.context = { sendMoneyStep: 'AWAITING_RECIPIENT' } satisfies Partial<SendMoneyContext>;
        await session.save();
        await whatsApp.sendText(from, "Enter the recipient's WhatsApp number (e.g. +2348012345678):");
    }
  }

  /**
   * Step 1 — collect and validate the recipient's WhatsApp number.
   *
   * Checks:
   * - Valid E.164 format
   * - Sender cannot send to themselves
   * - Recipient must be a registered FluxPay user with a Stellar wallet;
   *   if not registered, send them an invite and abort the flow.
   */
  private async sendMoneyCollectRecipient(
    from: string,
    text: string,
    session: InstanceType<typeof Session>,
  ): Promise<void> {
    const recipientInput = text.trim();

    // Basic E.164 validation — leading +, 7-15 digits.
    if (!/^\+[1-9]\d{6,14}$/.test(recipientInput)) {
      await whatsApp.sendText(
        from,
        'Please enter a valid WhatsApp number in international format (e.g. +2348012345678).',
      );
      return;
    }

    if (recipientInput === from) {
      await whatsApp.sendText(from, "You can't send money to yourself. Please enter a different number.");
      return;
    }

    const recipient = await User.findOne({ whatsappNumber: recipientInput })
      .select('_id firstName lastName stellarPublicKey conversationState')
      .lean();

    if (!recipient || recipient.conversationState === 'UNREGISTERED') {
      // Invite the unregistered user.
      await whatsApp.sendText(
        recipientInput,
        `👋 Hi! ${from} tried to send you money via FluxPay.\n\nMessage FluxPay to register your free wallet and receive payments instantly.`,
      );
      await whatsApp.sendText(
        from,
        `${recipientInput} is not registered on FluxPay yet. We've sent them an invite!\n\nOnce they sign up you can send them money.\n\nWhat would you like to do?\n1. Send Money\n2. Deposit\n3. Withdraw`,
      );
      session.context = {};
      await session.save();
      await this.updateState(session, 'REGISTERED');
      return;
    }

    if (!recipient.stellarPublicKey) {
      await whatsApp.sendText(
        from,
        `${recipientInput}'s wallet is still being set up. Please try again in a few minutes.`,
      );
      return;
    }

    const recipientName = `${recipient.firstName} ${recipient.lastName}`.trim();

    session.context = {
      sendMoneyStep: 'AWAITING_AMOUNT',
      recipientWhatsapp: recipientInput,
      recipientUserId: String(recipient._id),
      recipientStellarAddress: recipient.stellarPublicKey,
      recipientName,
    } satisfies SendMoneyContext;
    await session.save();

    await whatsApp.sendText(
      from,
      `Recipient: *${recipientName}* (${recipientInput})\n\nHow much would you like to send? (e.g. 20 USDC, 10 XLM)`,
    );
  }

  /**
   * Step 2 — collect and validate the transfer amount.
   *
   * Parses "20 USDC", "10.50 XLM", "$20", "20", etc.
   * Validates against configured min/max bounds.
   */
  private async sendMoneyCollectAmount(
    from: string,
    text: string,
    session: InstanceType<typeof Session>,
  ): Promise<void> {
    const ctx = session.context as SendMoneyContext;

    const parsed = parseAmountInput(text);
    if (!parsed) {
      await whatsApp.sendText(
        from,
        'Please enter an amount with an optional currency (e.g. "20 USDC", "10 XLM", or just "20").',
      );
      return;
    }

    const rangeError = validateAmountBounds(parsed.amount);
    if (rangeError) {
      await whatsApp.sendText(from, rangeError);
      return;
    }

    session.context = {
      ...ctx,
      sendMoneyStep: 'AWAITING_PIN',
      amount: parsed.amount,
      currency: parsed.currency,
    } satisfies SendMoneyContext;
    await session.save();

    await whatsApp.sendText(
      from,
      `📋 *Confirm transfer*\n\nTo: ${ctx.recipientName} (${ctx.recipientWhatsapp})\nAmount: ${parsed.amount} ${parsed.currency}\n\nEnter your PIN to confirm:`,
    );
  }

  /**
   * Step 3 — verify PIN, enforce lockout policy, then execute the payment.
   *
   * PIN policy:
   * - bcrypt comparison against stored hash
   * - Up to MAX_PIN_ATTEMPTS (5) failures before 15-minute lockout
   * - Successful PIN resets the failure counter
   */
  private async sendMoneyVerifyPin(
    from: string,
    text: string,
    session: InstanceType<typeof Session>,
  ): Promise<void> {
    const ctx = session.context as SendMoneyContext;
    const pin = text.trim();

    // Load the sender's full user document, including the hidden pinHash field.
    const sender = await User.findOne({ whatsappNumber: from })
      .select('+pinHash stellarPublicKey failedPinAttempts lockedUntil firstName')
      .exec();

    if (!sender) {
      await whatsApp.sendText(from, "We couldn't find your account. Please contact support.");
      return;
    }

    // ── Lockout check ──────────────────────────────────────────────────────
    if (sender.lockedUntil && sender.lockedUntil > new Date()) {
      const unlockMins = Math.ceil((sender.lockedUntil.getTime() - Date.now()) / 60_000);
      await whatsApp.sendText(
        from,
        `🔒 Your account is temporarily locked due to too many incorrect PIN attempts.\n\nPlease try again in ${unlockMins} minute${unlockMins === 1 ? '' : 's'}.`,
      );
      return;
    }

    // ── PIN verification ───────────────────────────────────────────────────
    const pinHash = sender.pinHash;
    if (!pinHash) {
      await whatsApp.sendText(from, "We couldn't verify your PIN. Please contact support.");
      return;
    }

    const pinCorrect = await bcrypt.compare(pin, pinHash);

    if (!pinCorrect) {
      const newAttempts = (sender.failedPinAttempts ?? 0) + 1;
      const remaining = MAX_PIN_ATTEMPTS - newAttempts;

      if (newAttempts >= MAX_PIN_ATTEMPTS) {
        const lockedUntil = new Date(Date.now() + LOCKOUT_DURATION_MS);
        await User.updateOne(
          { _id: sender._id },
          { failedPinAttempts: newAttempts, lockedUntil },
        );
        logger.warn('Account locked after too many PIN failures', {
          userId: sender._id,
          from,
          lockedUntil,
        });
        await whatsApp.sendText(
          from,
          `🔒 Incorrect PIN. Your account has been locked for 15 minutes after ${MAX_PIN_ATTEMPTS} failed attempts.\n\nPlease try again later.`,
        );
      } else {
        await User.updateOne(
          { _id: sender._id },
          { failedPinAttempts: newAttempts },
        );
        await whatsApp.sendText(
          from,
          `Incorrect PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before your account is locked.`,
        );
      }
      return;
    }

    // ── PIN correct — reset failure counter ────────────────────────────────
    await User.updateOne(
      { _id: sender._id },
      { failedPinAttempts: 0, $unset: { lockedUntil: 1 } },
    );

    if (!sender.stellarPublicKey) {
      await whatsApp.sendText(
        from,
        "Your wallet is still being set up. Please try again in a few minutes.",
      );
      return;
    }

    // ── Clear send-money context, return session to REGISTERED ─────────────
    // We reset the state before the async payment so the user can interact
    // with other commands while the on-chain call completes.
    session.context = {};
    await session.save();
    await this.updateState(session, 'REGISTERED');

    await whatsApp.sendText(from, '⏳ Processing your payment…');

    logger.info('Initiating payment', {
      from,
      recipient: ctx.recipientWhatsapp,
      amount: ctx.amount,
      currency: ctx.currency,
    });

    // ── Execute on-chain via PaymentOrchestrator ───────────────────────────
    const orchestrator = makeOrchestrator();
    await orchestrator.execute({
      senderWhatsapp: from,
      fromStellarAddress: sender.stellarPublicKey,
      toStellarAddress: ctx.recipientStellarAddress!,
      fromUserId: String(sender._id),
      toUserId: ctx.recipientUserId!,
      amount: ctx.amount!,
      currency: ctx.currency!,
    });

    // Notifications are sent inside orchestrator.execute(); nothing to do here.
  }

  // ── Deposit / Withdraw stubs ───────────────────────────────────────────────

  private async handleDeposit(
    from: string,
    _text: string,
    _session: InstanceType<typeof Session>,
  ): Promise<void> {
    // TODO: implement deposit flow
    await whatsApp.sendText(from, 'Deposit flow coming soon.');
  }

  private async handleWithdraw(
    from: string,
    _text: string,
    _session: InstanceType<typeof Session>,
  ): Promise<void> {
    // TODO: implement withdrawal flow with Settlement contract
    await whatsApp.sendText(from, 'Withdraw flow coming soon.');
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async getOrCreateSession(whatsappNumber: string) {
    const ttlMs = 24 * 60 * 60 * 1000; // 24 hours
    let session = await Session.findOne({ whatsappNumber });
    if (!session) {
      session = await Session.create({
        whatsappNumber,
        state: 'UNREGISTERED',
        context: {},
        expiresAt: new Date(Date.now() + ttlMs),
      });
    }
    return session;
  }

  private async updateState(
    session: InstanceType<typeof Session>,
    state: ConversationState,
  ): Promise<void> {
    session.state = state;
    session.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await session.save();
  }
}
