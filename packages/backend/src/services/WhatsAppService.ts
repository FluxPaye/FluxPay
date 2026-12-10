import axios from 'axios';
import logger from '../utils/logger';

/**
 * WhatsAppService
 *
 * Sends outbound messages via the WhatsApp Business Cloud API.
 * Inbound messages are received through the webhook handler.
 */
export class WhatsAppService {
  private readonly apiUrl: string;
  private readonly phoneNumberId: string;
  private readonly accessToken: string;

  constructor() {
    this.apiUrl = process.env.WHATSAPP_API_URL ?? 'https://graph.facebook.com';
    this.phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID ?? '';
    this.accessToken = process.env.WHATSAPP_ACCESS_TOKEN ?? '';
  }

  /**
   * Send a plain text message to a WhatsApp number.
   */
  async sendText(to: string, text: string): Promise<void> {
    const url = `${this.apiUrl}/v18.0/${this.phoneNumberId}/messages`;

    try {
      await axios.post(
        url,
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'text',
          text: { body: text },
        },
        {
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
            'Content-Type': 'application/json',
          },
        },
      );
      logger.info('WhatsApp message sent', { to });
    } catch (error) {
      logger.error('Failed to send WhatsApp message', { to, error });
      throw error;
    }
  }

  /**
   * Send an interactive list message (menu).
   * TODO: implement full interactive message payload.
   */
  async sendMenu(to: string, _menuItems: { id: string; title: string }[]): Promise<void> {
    logger.info('WhatsAppService.sendMenu called (not yet implemented)', { to });
    throw new Error('Not implemented');
  }
}
