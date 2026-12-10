import { Schema, model, Document } from 'mongoose';

export type TransactionStatus = 'pending' | 'submitted' | 'confirmed' | 'failed';
export type TransactionType = 'send' | 'deposit' | 'withdraw';

export interface ITransaction extends Document {
  senderId: string;         // User document id
  recipientId?: string;     // User document id (for send)
  type: TransactionType;
  status: TransactionStatus;
  amountRaw: string;        // Amount in stroops (string to avoid precision loss)
  asset: string;            // e.g. "USDC", "XLM"
  stellarTxHash?: string;   // On-chain transaction hash
  contractPaymentRef?: string; // Payment contract reference (hex)
  errorMessage?: string;
  createdAt: Date;
  updatedAt: Date;
}

const TransactionSchema = new Schema<ITransaction>(
  {
    senderId: { type: String, required: true, index: true },
    recipientId: { type: String },
    type: { type: String, enum: ['send', 'deposit', 'withdraw'], required: true },
    status: {
      type: String,
      enum: ['pending', 'submitted', 'confirmed', 'failed'],
      default: 'pending',
    },
    amountRaw: { type: String, required: true },
    asset: { type: String, required: true },
    stellarTxHash: { type: String },
    contractPaymentRef: { type: String },
    errorMessage: { type: String },
  },
  { timestamps: true },
);

export const Transaction = model<ITransaction>('Transaction', TransactionSchema);
