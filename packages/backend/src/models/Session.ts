import { Schema, model, Document } from 'mongoose';

/**
 * Conversation states for the WhatsApp bot state machine.
 */
export type ConversationState =
  | 'UNREGISTERED'
  | 'AWAITING_NAME'
  | 'AWAITING_COUNTRY'
  | 'AWAITING_VERIFICATION'
  | 'AWAITING_PIN_SETUP'
  | 'REGISTERED'
  | 'SEND_MONEY'
  | 'DEPOSIT'
  | 'WITHDRAW';

export interface ISession extends Document {
  whatsappNumber: string;
  state: ConversationState;
  /** Temporary key/value store for in-progress flows (e.g. pending amount, recipient). */
  context: Record<string, unknown>;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const SessionSchema = new Schema<ISession>(
  {
    whatsappNumber: { type: String, required: true, unique: true, index: true },
    state: {
      type: String,
      enum: [
        'UNREGISTERED',
        'AWAITING_NAME',
        'AWAITING_COUNTRY',
        'AWAITING_VERIFICATION',
        'AWAITING_PIN_SETUP',
        'REGISTERED',
        'SEND_MONEY',
        'DEPOSIT',
        'WITHDRAW',
      ],
      default: 'UNREGISTERED',
    },
    context: { type: Schema.Types.Mixed, default: {} },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

// Automatically remove expired sessions via MongoDB TTL index.
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Session = model<ISession>('Session', SessionSchema);
