import axios, { AxiosError, AxiosInstance, AxiosResponse } from 'axios';
import logger from '../utils/logger';

// ── Constants ─────────────────────────────────────────────────────────────────

/** Graph API version used for all requests. */
const API_VERSION = 'v19.0';

/** Maximum number of retry attempts on 5xx responses. */
const MAX_RETRIES = 3;

/** Base delay in ms before the first retry (doubles on each attempt). */
const RETRY_BASE_DELAY_MS = 500;

/**
 * Name of the approved Meta template sent to the SENDER once a payment is
 * confirmed on Stellar. See docs/whatsapp-templates.md.
 * Body: "Your payment of {{1}} {{2}} to {{3}} has been confirmed.
 *        Transaction reference: {{4}}."
 */
const TEMPLATE_PAYMENT_SENT =
  process.env.WHATSAPP_TEMPLATE_PAYMENT_SENT ?? 'payment_sent_confirmation';

/**
 * Name of the approved Meta template sent to the RECIPIENT once a payment is
 * confirmed on Stellar. See docs/whatsapp-templates.md.
 * Body: "You have received {{1}} {{2}} from {{3}}. It is now available in
 *        your FluxPay wallet."
 */
const TEMPLATE_PAYMENT_RECEIVED =
  process.env.WHATSAPP_TEMPLATE_PAYMENT_RECEIVED ?? 'payment_received_notification';

/** BCP-47 language code the templates were registered under. */
const TEMPLATE_LANGUAGE =
  process.env.WHATSAPP_TEMPLATE_LANGUAGE ?? 'en_US';

/**
 * Name of the approved Meta template sent to a user when a deposit is
 * confirmed and credited. See docs/whatsapp-templates.md.
 * Body: "Your deposit of {{1}} {{2}} is confirmed and has been credited to
 *        your FluxPay wallet. Reference: {{3}}."
 */
const TEMPLATE_DEPOSIT_CONFIRMED =
  process.env.WHATSAPP_TEMPLATE_DEPOSIT_CONFIRMED ?? 'deposit_confirmed';

/**
 * Name of the approved Meta template sent to a user when a deposit fails
 * or times out. See docs/whatsapp-templates.md.
 * Body: "We could not confirm your deposit of {{1}} {{2}}. Reference: {{3}}.
 *        If you already transferred funds, please contact support with
 *        this reference."
 */
const TEMPLATE_DEPOSIT_FAILED =
  process.env.WHATSAPP_TEMPLATE_DEPOSIT_FAILED ?? 'deposit_failed';

// ── Payload types ─────────────────────────────────────────────────────────────

/** A single row inside a list section. */
export interface ListRow {
  /** Unique row identifier returned in the webhook on selection. Max 200 chars. */
  id: string;
  /** Row title shown to the user. Max 24 chars. */
  title: string;
  /** Optional description shown below the title. Max 72 chars. */
  description?: string;
}

/** A section in a `sendInteractiveList` message. */
export interface ListSection {
  /** Section heading. Max 24 chars. */
  title: string;
  /** Rows within this section. Combined total across all sections must be ≤ 10. */
  rows: ListRow[];
}

/** A single quick-reply button. */
export interface ReplyButton {
  /** Unique button identifier returned in the webhook on tap. Max 256 chars. */
  id: string;
  /** Button label shown to the user. Must be unique across buttons. Max 20 chars. */
  title: string;
}

/** A single component parameter for a template message body. */
export interface TemplateParam {
  /** Parameter type — only `'text'` is used for simple variable substitution. */
  type: 'text';
  /** The substitution value. */
  text: string;
}

/**
 * Parameters for the `payment_sent_confirmation` template (sent to the
 * sender). Placeholder order in the template body is amount, currency,
 * recipient name, transaction reference — the mapping below must match it.
 */
export interface PaymentConfirmationParams {
  /** Display name of the payment recipient. */
  recipientName: string;
  /** Decimal amount as a string, e.g. `"20.00"`. */
  amount: string;
  /** Asset code, e.g. `USDC` or `XLM`. */
  currency: string;
  /** Transaction reference — FluxPay payment ref or Stellar tx hash. */
  txReference: string;
}

/**
 * Parameters for the `payment_received_notification` template (sent to the
 * recipient). Placeholder order in the template body is amount, currency,
 * sender name — the mapping below must match it.
 */
export interface PaymentReceivedParams {
  /** Display name of the payment sender. */
  senderName: string;
  /** Decimal amount as a string, e.g. `"20.00"`. */
  amount: string;
  /** Asset code, e.g. `USDC` or `XLM`. */
  currency: string;
}

/**
 * Parameters for the `deposit_confirmed` and `deposit_failed` templates.
 * Placeholder order in both template bodies is amount, currency,
 * reference — the mapping below must match it.
 */
export interface DepositOutcomeParams {
  /** Decimal amount as a string, e.g. `"100.00"`. */
  amount: string;
  /** Asset code, e.g. `USDC` or `XLM`. */
  currency: string;
  /** FluxPay deposit reference (`dep_…`). */
  reference: string;
}

/** Successful response shape returned by the Meta Messages API. */
export interface WhatsAppMessageResponse {
  messaging_product: string;
  contacts: Array<{ input: string; wa_id: string }>;
  messages: Array<{ id: string }>;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/** Returns true when the HTTP status code should trigger a retry. */
function isRetryable(status: number): boolean {
  return status >= 500 && status <= 599;
}

/** Exponential back-off: 500 ms, 1000 ms, 2000 ms, … */
function backoff(attempt: number): Promise<void> {
  const delay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
  return new Promise((resolve) => setTimeout(resolve, delay));
}

// ── Service ───────────────────────────────────────────────────────────────────

/**
 * WhatsAppService
 *
 * Sends outbound messages through the WhatsApp Business Cloud API
 * (Meta Graph API).  Every outbound message in FluxPay goes through
 * one of the methods below.
 *
 * Environment variables consumed:
 *   WHATSAPP_API_URL          — Graph API base URL (default: https://graph.facebook.com)
 *   WHATSAPP_PHONE_NUMBER_ID  — WhatsApp Business phone number ID
 *   WHATSAPP_ACCESS_TOKEN     — Permanent system or business access token
 */
export class WhatsAppService {
  private readonly http: AxiosInstance;
  private readonly phoneNumberId: string;
  private readonly messagesUrl: string;

  constructor() {
    const apiUrl =
      process.env.WHATSAPP_API_URL ?? 'https://graph.facebook.com';
    this.phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID ?? '';
    const accessToken = process.env.WHATSAPP_ACCESS_TOKEN ?? '';

    if (!this.phoneNumberId) {
      throw new Error('Missing required env var: WHATSAPP_PHONE_NUMBER_ID');
    }
    if (!accessToken) {
      throw new Error('Missing required env var: WHATSAPP_ACCESS_TOKEN');
    }

    this.messagesUrl = `${apiUrl}/${API_VERSION}/${this.phoneNumberId}/messages`;

    this.http = axios.create({
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    });
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  /**
   * Send a plain-text message to a WhatsApp number.
   *
   * @param to   - Recipient phone number in E.164 format, e.g. `+2348012345678`
   * @param text - Message body. Plain text; URLs are automatically hyperlinked.
   */
  async sendText(to: string, text: string): Promise<void> {
    logger.info('WhatsAppService.sendText', { to });

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { body: text },
    };

    await this.post(payload, 'sendText', to);
  }

  /**
   * Send an interactive list message (menu picker).
   *
   * Displays a button that opens a scrollable list of sections and rows.
   * Supports up to 10 sections with a combined maximum of 10 rows.
   *
   * @param to           - Recipient phone number in E.164 format
   * @param header       - Optional header text shown above the body. Max 60 chars.
   * @param body         - Main message body text. Max 4096 chars.
   * @param buttonLabel  - Label on the button that opens the list. Max 20 chars.
   * @param sections     - Array of sections, each containing rows.
   * @param footer       - Optional footer text. Max 60 chars.
   */
  async sendInteractiveList(
    to: string,
    header: string | null,
    body: string,
    buttonLabel: string,
    sections: ListSection[],
    footer?: string
  ): Promise<void> {
    logger.info('WhatsAppService.sendInteractiveList', { to });

    const interactive: Record<string, unknown> = {
      type: 'list',
      body: { text: body },
      action: {
        button: buttonLabel,
        sections,
      },
    };

    if (header) {
      interactive['header'] = { type: 'text', text: header };
    }
    if (footer) {
      interactive['footer'] = { text: footer };
    }

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive,
    };

    await this.post(payload, 'sendInteractiveList', to);
  }

  /**
   * Send an interactive reply-buttons message (up to 3 quick-reply buttons).
   *
   * @param to      - Recipient phone number in E.164 format
   * @param body    - Message body text shown above the buttons. Max 1024 chars.
   * @param buttons - Array of 1–3 reply buttons.
   * @param header  - Optional text header. Max 60 chars.
   * @param footer  - Optional footer text. Max 60 chars.
   */
  async sendInteractiveButtons(
    to: string,
    body: string,
    buttons: ReplyButton[],
    header?: string,
    footer?: string
  ): Promise<void> {
    if (buttons.length === 0 || buttons.length > 3) {
      throw new Error(
        `sendInteractiveButtons requires 1–3 buttons; received ${buttons.length}`
      );
    }

    logger.info('WhatsAppService.sendInteractiveButtons', {
      to,
      buttonCount: buttons.length,
    });

    const interactive: Record<string, unknown> = {
      type: 'button',
      body: { text: body },
      action: {
        buttons: buttons.map((btn) => ({
          type: 'reply',
          reply: { id: btn.id, title: btn.title },
        })),
      },
    };

    if (header) {
      interactive['header'] = { type: 'text', text: header };
    }
    if (footer) {
      interactive['footer'] = { text: footer };
    }

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive,
    };

    await this.post(payload, 'sendInteractiveButtons', to);
  }

  /**
   * Send a pre-approved message template.
   *
   * Templates are the only message type that can be sent outside a 24-hour
   * customer-service window.  Variable placeholders in the template body are
   * filled in order by the `params` array.
   *
   * @param to           - Recipient phone number in E.164 format
   * @param templateName - Exact name of the approved template
   * @param languageCode - BCP-47 language code (e.g. `'en_US'`)
   * @param params       - Ordered list of text parameters for the template body
   */
  async sendTemplate(
    to: string,
    templateName: string,
    languageCode: string,
    params: TemplateParam[]
  ): Promise<void> {
    logger.info('WhatsAppService.sendTemplate', { to, templateName });

    const components: Array<Record<string, unknown>> = [];
    if (params.length > 0) {
      components.push({
        type: 'body',
        parameters: params,
      });
    }

    const payload = {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: templateName,
        language: { code: languageCode },
        ...(components.length > 0 && { components }),
      },
    };

    await this.post(payload, 'sendTemplate', to);
  }

  /**
   * Notify the SENDER that their payment was confirmed on Stellar, using the
   * approved `payment_sent_confirmation` utility template. Because this is a
   * template message it may be sent outside the 24-hour customer-service
   * window — confirmation is asynchronous and may land hours after the
   * sender's last message.
   *
   * Template body (docs/whatsapp-templates.md):
   *   "Your payment of {{1}} {{2}} to {{3}} has been confirmed.
   *    Transaction reference: {{4}}."
   *
   * @param to     - Sender's phone number in E.164 format
   * @param params - Amount, currency, recipient name and transaction reference
   */
  async sendPaymentConfirmation(
    to: string,
    params: PaymentConfirmationParams
  ): Promise<void> {
    const bodyParams = this.requireBodyParams(
      'sendPaymentConfirmation',
      to,
      params.amount,
      params.currency,
      params.recipientName,
      params.txReference
    );

    logger.info('WhatsAppService.sendPaymentConfirmation', {
      to,
      template: TEMPLATE_PAYMENT_SENT,
      txReference: bodyParams[3],
    });

    await this.sendTemplate(
      to,
      TEMPLATE_PAYMENT_SENT,
      TEMPLATE_LANGUAGE,
      bodyParams.map((text) => ({ type: 'text' as const, text }))
    );
  }

  /**
   * Notify the RECIPIENT that an incoming payment was confirmed on Stellar,
   * using the approved `payment_received_notification` utility template.
   * Safe to send outside the 24-hour window for the same reason as above.
   *
   * Template body (docs/whatsapp-templates.md):
   *   "You have received {{1}} {{2}} from {{3}}. It is now available in your
   *    FluxPay wallet."
   *
   * @param to     - Recipient's phone number in E.164 format
   * @param params - Amount, currency and sender name
   */
  async sendPaymentReceived(
    to: string,
    params: PaymentReceivedParams
  ): Promise<void> {
    const bodyParams = this.requireBodyParams(
      'sendPaymentReceived',
      to,
      params.amount,
      params.currency,
      params.senderName
    );

    logger.info('WhatsAppService.sendPaymentReceived', {
      to,
      template: TEMPLATE_PAYMENT_RECEIVED,
    });

    await this.sendTemplate(
      to,
      TEMPLATE_PAYMENT_RECEIVED,
      TEMPLATE_LANGUAGE,
      bodyParams.map((text) => ({ type: 'text' as const, text }))
    );
  }

  /**
   * Notify a user that their fiat deposit was confirmed and credited to
   * their FluxPay wallet, using the approved `deposit_confirmed` utility
   * template. Confirmation is asynchronous — the provider webhook may land
   * well outside the 24-hour messaging window — so a template is required.
   *
   * Template body (docs/whatsapp-templates.md):
   *   "Your deposit of {{1}} {{2}} is confirmed and has been credited to
   *    your FluxPay wallet. Reference: {{3}}."
   *
   * @param to     - User's phone number in E.164 format
   * @param params - Amount, currency and deposit reference
   */
  async sendDepositConfirmed(
    to: string,
    params: DepositOutcomeParams
  ): Promise<void> {
    const bodyParams = this.requireBodyParams(
      'sendDepositConfirmed',
      to,
      params.amount,
      params.currency,
      params.reference
    );

    logger.info('WhatsAppService.sendDepositConfirmed', {
      to,
      template: TEMPLATE_DEPOSIT_CONFIRMED,
      reference: bodyParams[2],
    });

    await this.sendTemplate(
      to,
      TEMPLATE_DEPOSIT_CONFIRMED,
      TEMPLATE_LANGUAGE,
      bodyParams.map((text) => ({ type: 'text' as const, text }))
    );
  }

  /**
   * Notify a user that their deposit failed or timed out, using the
   * approved `deposit_failed` utility template. The failure reason is
   * logged server-side but is not sent to the user; support reconciles
   * individual cases with the reference.
   *
   * Template body (docs/whatsapp-templates.md):
   *   "We could not confirm your deposit of {{1}} {{2}}. Reference: {{3}}.
   *    If you already transferred funds, please contact support with this
   *    reference."
   *
   * @param to     - User's phone number in E.164 format
   * @param params - Amount, currency and deposit reference
   */
  async sendDepositFailed(
    to: string,
    params: DepositOutcomeParams
  ): Promise<void> {
    const bodyParams = this.requireBodyParams(
      'sendDepositFailed',
      to,
      params.amount,
      params.currency,
      params.reference
    );

    logger.info('WhatsAppService.sendDepositFailed', {
      to,
      template: TEMPLATE_DEPOSIT_FAILED,
      reference: bodyParams[2],
    });

    await this.sendTemplate(
      to,
      TEMPLATE_DEPOSIT_FAILED,
      TEMPLATE_LANGUAGE,
      bodyParams.map((text) => ({ type: 'text' as const, text }))
    );
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  /**
   * Validates ordered template body parameters: every value must be a
   * present, non-whitespace string. Returns the trimmed values in the order
   * given. A missing parameter would make Meta reject the send with error
   * code 132000 ("param mismatch"), so it is caught here with a clearer
   * message before any HTTP call is made.
   */
  private requireBodyParams(
    method: string,
    to: string,
    ...values: string[]
  ): string[] {
    return values.map((value, index) => {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed) {
        const msg =
          `WhatsAppService.${method}: missing or empty body parameter ` +
          `#${index + 1} for template send (to: ${to})`;
        logger.error(msg);
        throw new Error(msg);
      }
      return trimmed;
    });
  }

  /**
   * POST a payload to the Messages API with automatic retry on 5xx responses.
   *
   * - 5xx errors are retried up to `MAX_RETRIES` times with exponential back-off.
   * - 4xx errors are thrown immediately without retry and include the Meta
   *   error message in the thrown error.
   * - Network/timeout errors are thrown immediately.
   */
  private async post(
    payload: unknown,
    method: string,
    to: string
  ): Promise<WhatsAppMessageResponse> {
    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response: AxiosResponse<WhatsAppMessageResponse> =
          await this.http.post(this.messagesUrl, payload);

        const msgId = response.data.messages?.[0]?.id ?? '(no id)';
        logger.info(`WhatsAppService.${method} succeeded`, { to, msgId });
        return response.data;
      } catch (err) {
        const axiosErr = err as AxiosError<{ error?: { message?: string; code?: number } }>;

        if (axiosErr.response) {
          const { status } = axiosErr.response;
          const metaMsg =
            axiosErr.response.data?.error?.message ?? axiosErr.message;
          const metaCode = axiosErr.response.data?.error?.code;

          // 4xx — client error; do not retry.
          if (!isRetryable(status)) {
            const msg =
              `WhatsApp API ${status} error in ${method} (to: ${to})` +
              (metaCode !== undefined ? `, code: ${metaCode}` : '') +
              `: ${metaMsg}`;
            logger.error(msg);
            throw new Error(msg);
          }

          // 5xx — server error; retry if budget allows.
          lastError = new Error(
            `WhatsApp API ${status} error in ${method} (to: ${to}): ${metaMsg}`
          );

          if (attempt < MAX_RETRIES) {
            logger.warn(
              `WhatsAppService.${method} received ${status}; ` +
                `retrying (attempt ${attempt + 1}/${MAX_RETRIES})`,
              { to }
            );
            await backoff(attempt);
            continue;
          }
        } else {
          // Network/timeout error — no response received; do not retry.
          const msg = `WhatsApp API network error in ${method} (to: ${to}): ${axiosErr.message}`;
          logger.error(msg);
          throw new Error(msg);
        }
      }
    }

    // All retries exhausted.
    const msg =
      `WhatsApp API failed after ${MAX_RETRIES} retries in ${method} (to: ${to}): ` +
      (lastError?.message ?? 'unknown error');
    logger.error(msg);
    throw new Error(msg);
  }
}
