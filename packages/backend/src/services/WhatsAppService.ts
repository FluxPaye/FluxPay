import axios, { AxiosError, AxiosInstance, AxiosResponse } from 'axios';
import logger from '../utils/logger';

// ── Constants ─────────────────────────────────────────────────────────────────

/** Graph API version used for all requests. */
const API_VERSION = 'v19.0';

/** Maximum number of retry attempts on 5xx responses. */
const MAX_RETRIES = 3;

/** Base delay in ms before the first retry (doubles on each attempt). */
const RETRY_BASE_DELAY_MS = 500;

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

  // ── Private helpers ─────────────────────────────────────────────────────────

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
