import mongoose, { Schema } from "mongoose";

interface ICashfreeCheckoutLock {
  key: string;
  token: string;
  expiresAt: Date;
}

const schema = new Schema<ICashfreeCheckoutLock>(
  {
    key: { type: String, required: true, unique: true },
    token: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false },
);

schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model<ICashfreeCheckoutLock>(
  "CashfreeCheckoutLock",
  schema,
);
