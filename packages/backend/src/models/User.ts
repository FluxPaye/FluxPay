import { Schema, model, Document } from 'mongoose';

// ── Supported currencies ─────────────────────────────────────────────────────

export const SUPPORTED_CURRENCIES = ['USDC', 'XLM'] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

// ── Conversation states ──────────────────────────────────────────────────────
// These mirror the state machine described in docs/architecture.md.
// The Message Handler reads and writes conversationState to route each
// incoming WhatsApp message to the correct handler.

export const CONVERSATION_STATES = [
  'UNREGISTERED',
  'AWAITING_NAME',
  'AWAITING_COUNTRY',
  'AWAITING_VERIFICATION',
  'AWAITING_PIN_SETUP',
  'REGISTERED',
  'SEND_MONEY',
  'DEPOSIT',
  'WITHDRAW',
] as const;
export type ConversationState = (typeof CONVERSATION_STATES)[number];

// ── TypeScript interface ─────────────────────────────────────────────────────

/**
 * IUser represents a FluxPay user account as stored in MongoDB.
 *
 * Every WhatsApp interaction is keyed to a user record via `whatsappNumber`.
 * The Message Handler reads `conversationState` on every incoming message to
 * determine which part of the conversation flow the user is in.
 *
 * Security notes:
 * - `pinHash` is excluded from query results by default (select: false).
 *   Callers that need it must explicitly project it in: `.select('+pinHash')`.
 * - `stellarPublicKey` is a public key only — no private key is ever stored.
 * - `failedPinAttempts` and `lockedUntil` implement the account-lockout
 *   policy (locked after 5 consecutive failures, as described in SECURITY.md).
 */
export interface IUser extends Document {
  /** E.164 phone number, e.g. +12025551234. Unique across all users. */
  whatsappNumber: string;

  /** User's given name. */
  firstName: string;

  /** User's family name. */
  lastName: string;

  /** Optional contact email address. */
  email?: string;

  /**
   * ISO 3166-1 alpha-2 country code, e.g. "KE", "NG", "US".
   * Stored as uppercase two-letter string; validation is application-level.
   */
  country: string;

  /** Preferred settlement currency. */
  currency: SupportedCurrency;

  /** Whether the user has completed identity verification. Defaults to false. */
  isVerified: boolean;

  /**
   * The user's Stellar account public key (G... address).
   * Absent until the user has set up a wallet.
   */
  stellarPublicKey?: string;

  /**
   * bcrypt hash of the user's transaction PIN.
   * Never returned by default queries — callers must use `.select('+pinHash')`.
   */
  pinHash?: string;

  /**
   * Current position in the WhatsApp conversation state machine.
   * The Message Handler updates this on every state transition.
   */
  conversationState: string;

  /** Count of consecutive failed PIN attempts since the last successful one. */
  failedPinAttempts: number;

  /**
   * When the account lockout expires.
   * Null/absent means the account is not locked.
   */
  lockedUntil?: Date;

  /** Automatically managed by Mongoose timestamps option. */
  createdAt: Date;

  /** Automatically managed by Mongoose timestamps option. */
  updatedAt: Date;
}

// ── Schema ───────────────────────────────────────────────────────────────────

const UserSchema = new Schema<IUser>(
  {
    whatsappNumber: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },

    firstName: {
      type: String,
      required: true,
      trim: true,
    },

    lastName: {
      type: String,
      required: true,
      trim: true,
    },

    email: {
      type: String,
      trim: true,
      lowercase: true,
    },

    country: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      minlength: 2,
      maxlength: 2,
    },

    currency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
      required: true,
    },

    isVerified: {
      type: Boolean,
      default: false,
    },

    stellarPublicKey: {
      type: String,
      trim: true,
    },

    pinHash: {
      type: String,
      // Never returned by default — callers must project with .select('+pinHash')
      select: false,
    },

    conversationState: {
      type: String,
      default: 'UNREGISTERED',
    },

    failedPinAttempts: {
      type: Number,
      default: 0,
    },

    lockedUntil: {
      type: Date,
    },
  },
  {
    // Automatically adds and maintains createdAt and updatedAt fields.
    timestamps: true,
  },
);

// ── Model ────────────────────────────────────────────────────────────────────

export const User = model<IUser>('User', UserSchema);
