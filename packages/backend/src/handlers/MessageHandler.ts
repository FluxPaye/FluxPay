import { Session, ConversationState } from '../models/Session';
import { User } from '../models/User';
import { WhatsAppService } from '../services/WhatsAppService';
import { DepositService } from '../services/DepositService';
import { InvalidAmountError } from '../utils/money';
import logger from '../utils/logger';

const whatsApp = new WhatsAppService();
const depositService = new DepositService();

// ── Message templates ────────────────────────────────────────────────────────

/**
 * Full command reference sent in response to "help", "?", or "menu".
 * Kept under WhatsApp's 4,096-character body limit.
 */
const HELP_MESSAGE = `💸 *FluxPay — Available Commands*

Here's what you can do:

1️⃣  *Send Money*
   Transfer USDC or XLM to any WhatsApp number instantly.
   Reply: _send money_ or _1_

2️⃣  *Deposit*
   Add funds to your FluxPay wallet from your bank account.
   Reply: _deposit_ or _2_

3️⃣  *Withdraw*
   Send your wallet balance to your bank account.
   Reply: _withdraw_ or _3_

4️⃣  *Balance*
   Check your current USDC and XLM wallet balances.
   Reply: _balance_ or _4_

5️⃣  *History*
   View your last 5 transactions.
   Reply: _history_ or _5_

6️⃣  *Help*
   Show this menu at any time.
   Reply: _help_, _?_, or _menu_

———
Need support? Contact us at support@fluxpay.io`;

/**
 * Onboarding tips sent immediately after a user completes registration.
 * Follows the wallet-ready confirmation so it arrives as a second message
 * and doesn't feel crammed together.
 */
const ONBOARDING_MESSAGE = `🎉 *Welcome to FluxPay!*

Your wallet is set up and ready to use. Here are a few tips to get started:

✅  *Try a test payment* — send a small amount to your own number to see how it works. Reply *Send Money* to begin.

🔒  *Keep your PIN private* — your 4–6 digit PIN authorises every payment. Never share it.

💡  *Check your balance anytime* — reply *Balance* to see your USDC and XLM holdings.

❓  *Not sure what to do?* — reply *Help* at any time to see all available commands.`;

// ── Keyword sets ─────────────────────────────────────────────────────────────

/** Lowercase keywords that trigger the help menu from any conversation state. */
const HELP_KEYWORDS = new Set(['help', '?', 'menu']);

// ── Handler ───────────────────────────────────────────────────────────────────

/**
 * MessageHandler
 *
 * Routes inbound WhatsApp messages to the correct handler
 * based on the user's current conversation state.
 *
 * State machine:
 *
 *   UNREGISTERED
 *     └─► AWAITING_NAME
 *           └─► AWAITING_COUNTRY
 *                 └─► AWAITING_VERIFICATION
 *                       └─► AWAITING_PIN_SETUP
 *                             └─► REGISTERED  (main menu)
 *                                   ├─► SEND_MONEY
 *                                   ├─► DEPOSIT
 *                                   └─► WITHDRAW
 *
 * Help keywords ("help", "?", "menu") are intercepted before the state
 * switch so they work from any state a registered user might be in.
 *
 * TODO: Implement each state's business logic.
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

  // ── Help ────────────────────────────────────────────────────────────────

  /**
   * Send the full command reference to the user.
   *
   * Triggered by the "help", "?", or "menu" keywords from any post-registration
   * state. Can also be called directly after onboarding or from other handlers
   * that need to surface available commands.
   *
   * @param to - Recipient phone number in E.164 format.
   */
  async handleHelp(to: string): Promise<void> {
    logger.info('Sending help message', { to });
    await whatsApp.sendText(to, HELP_MESSAGE);
  }

  // ── Onboarding ──────────────────────────────────────────────────────────

  /**
   * Send the post-registration onboarding tips.
   *
   * Called once, immediately after the user completes PIN setup and their
   * wallet transitions to REGISTERED. Sent as a second message so it doesn't
   * merge visually with the wallet-ready confirmation.
   *
   * @param to - Recipient phone number in E.164 format.
   */
  private async sendOnboardingTips(to: string): Promise<void> {
    logger.info('Sending onboarding tips', { to });
    await whatsApp.sendText(to, ONBOARDING_MESSAGE);
  }

  // ── State handlers ──────────────────────────────────────────────────────

  private async handleUnregistered(from: string, session: InstanceType<typeof Session>): Promise<void> {
    await whatsApp.sendText(
      from,
      'Welcome to FluxPay! Send money anywhere via WhatsApp.\n\nWhat is your full name?',
    );
    await this.updateState(session, 'AWAITING_NAME');
  }

  private async handleAwaitingName(from: string, text: string, session: InstanceType<typeof Session>): Promise<void> {
    // TODO: validate name input
    session.context = { ...session.context, name: text.trim() };
    await session.save();
    await whatsApp.sendText(from, `Nice to meet you, ${text.trim()}! Which country are you in?`);
    await this.updateState(session, 'AWAITING_COUNTRY');
  }

  private async handleAwaitingCountry(from: string, text: string, session: InstanceType<typeof Session>): Promise<void> {
    // TODO: validate country and check supported regions
    session.context = { ...session.context, country: text.trim() };
    await session.save();
    await whatsApp.sendText(from, "Great! We'll send you a verification code shortly. Please enter it here.");
    await this.updateState(session, 'AWAITING_VERIFICATION');
    // TODO: generate and send verification code
  }

  private async handleAwaitingVerification(from: string, _text: string, session: InstanceType<typeof Session>): Promise<void> {
    // TODO: verify the code
    await whatsApp.sendText(from, 'Verified! Please set a 4–6 digit PIN to secure your account.');
    await this.updateState(session, 'AWAITING_PIN_SETUP');
  }

  private async handleAwaitingPinSetup(from: string, _text: string, session: InstanceType<typeof Session>): Promise<void> {
    // TODO: validate PIN strength and store bcrypt hash
    // TODO: create Stellar wallet via StellarService

    // 1. Confirm the wallet is ready.
    await whatsApp.sendText(from, '✅ PIN set. Your FluxPay wallet is ready!');
    await this.updateState(session, 'REGISTERED');

    // 2. Send onboarding tips as a follow-up message.
    await this.sendOnboardingTips(from);
  }

  private async handleRegistered(from: string, text: string, session: InstanceType<typeof Session>): Promise<void> {
    const choice = text.trim().toLowerCase();

    if (choice === '1' || choice === 'send money') {
      await whatsApp.sendText(from, "Enter the recipient's WhatsApp number:");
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
      // Unrecognised input — show the help menu.
      await this.handleHelp(from);
    }
  }

  private async handleSendMoney(from: string, _text: string, _session: InstanceType<typeof Session>): Promise<void> {
    // TODO: implement full send-money flow (recipient, amount, PIN, contract invocation)
    await whatsApp.sendText(from, 'Send Money flow coming soon.');
  }

  /**
   * Deposit sub-flow (docs/payment-flows.md, Flow 4).
   *
   * The user selected "Deposit" from the main menu and has been prompted
   * for an amount. A single reply completes the conversational part:
   *
   *   1. The amount is validated (zero, negative, non-numeric, over-precise
   *      and over-limit input are rejected with a re-prompt).
   *   2. A PENDING deposit transaction is recorded in MongoDB.
   *   3. Virtual bank account details are sent in copy-friendly formatting
   *      with instructions to make the transfer.
   *   4. The session returns to REGISTERED — the pending outcome is tracked
   *      on the transaction record, not the conversation state.
   *
   * The terminal CONFIRMED / FAILED notifications arrive later through the
   * fiat provider webhook (or the timeout sweeper) and are handled by
   * DepositService.
   */
  private async handleDeposit(from: string, text: string, session: InstanceType<typeof Session>): Promise<void> {
    const user = await User.findOne({ whatsappNumber: from });

    if (!user) {
      await whatsApp.sendText(
        from,
        'We could not find a FluxPay account for this number. Reply "Hi" to register first.',
      );
      await this.updateState(session, 'REGISTERED');
      return;
    }

    const input = text.trim();

    if (!input) {
      await whatsApp.sendText(from, 'How much would you like to deposit? Reply with an amount, for example 100.');
      return;
    }

    if (input.toLowerCase() === 'cancel' || input.toLowerCase() === 'menu') {
      await whatsApp.sendText(from, 'Deposit cancelled. Reply with:\n1. Send Money\n2. Deposit\n3. Withdraw');
      await this.updateState(session, 'REGISTERED');
      return;
    }

    try {
      const { transaction, virtualAccount } = await depositService.initiateDeposit(user, input);

      await whatsApp.sendText(
        from,
        [
          `Deposit of ${transaction.amount} USDC started.`,
          `Reference: ${transaction.referenceId}`,
          '',
          'Make a bank transfer using these details:',
          '',
          `Bank: ${virtualAccount.bankName}`,
          `Account name: ${virtualAccount.accountName}`,
          `Account number: ${virtualAccount.accountNumber}`,
          `Bank code: ${virtualAccount.bankCode}`,
          '',
          `Transfer exactly ${transaction.amount} USD.`,
          'Your wallet is credited automatically once we receive the funds.',
          'This deposit reference expires in 24 hours.',
        ].join('\n'),
      );

      await this.updateState(session, 'REGISTERED');
    } catch (err) {
      if (err instanceof InvalidAmountError) {
        // Bad amount — keep the user in the DEPOSIT state and re-prompt.
        await whatsApp.sendText(from, `${err.message}\n\nHow much would you like to deposit?`);
        return;
      }

      logger.error('Deposit flow failed', {
        from,
        error: err instanceof Error ? err.message : String(err),
      });
      await whatsApp.sendText(
        from,
        'Sorry — we could not start this deposit right now. Please try again later.',
      );
      await this.updateState(session, 'REGISTERED');
    }
  }

  private async handleWithdraw(from: string, _text: string, _session: InstanceType<typeof Session>): Promise<void> {
    // TODO: implement withdrawal flow with Settlement contract
    await whatsApp.sendText(from, 'Withdraw flow coming soon.');
  }

  // ── Helpers ─────────────────────────────────────────────────────────────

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

  private async updateState(session: InstanceType<typeof Session>, state: ConversationState): Promise<void> {
    session.state = state;
    session.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await session.save();
  }
}
