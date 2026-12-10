import { Schema, model, Document } from 'mongoose';

export type RegistrationStatus = 'unregistered' | 'pending' | 'registered';

export interface IUser extends Document {
  whatsappNumber: string;   // E.164 format, e.g. +12025551234
  name?: string;
  country?: string;
  email?: string;
  pinHash?: string;         // bcrypt hash
  status: RegistrationStatus;
  walletId?: string;        // reference to Wallet document
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    whatsappNumber: { type: String, required: true, unique: true, index: true },
    name: { type: String },
    country: { type: String },
    email: { type: String },
    pinHash: { type: String },
    status: {
      type: String,
      enum: ['unregistered', 'pending', 'registered'],
      default: 'unregistered',
    },
    walletId: { type: String },
  },
  { timestamps: true },
);

export const User = model<IUser>('User', UserSchema);
