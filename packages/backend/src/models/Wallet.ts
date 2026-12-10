import { Schema, model, Document } from 'mongoose';

export interface IWallet extends Document {
  userId: string;           // reference to User document
  stellarPublicKey: string; // G... address
  active: boolean;
  frozen: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const WalletSchema = new Schema<IWallet>(
  {
    userId: { type: String, required: true, index: true },
    stellarPublicKey: { type: String, required: true, unique: true },
    active: { type: Boolean, default: true },
    frozen: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export const Wallet = model<IWallet>('Wallet', WalletSchema);
