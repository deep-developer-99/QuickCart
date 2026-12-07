import mongoose from "mongoose";

const connectDB = async (): Promise<void> => {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    throw new Error("MONGO_URI is required");
  }

  const configuredDatabase =
    mongoUri.match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^/?]*)/i)?.[1] ?? "";
  const expectedDatabase =
    process.env.QUICKCART_ENV === "staging" ? "quickcart_staging" : "quickcart";
  if (configuredDatabase !== expectedDatabase) {
    throw new Error(
      `Refusing database connection: expected ${expectedDatabase}, received ${configuredDatabase || "(missing)"}`,
    );
  }

  await mongoose.connect(mongoUri, {
    autoIndex: false,
    autoCreate: false,
  });

  if (mongoose.connection.name !== expectedDatabase) {
    await mongoose.disconnect();
    throw new Error(
      `Refusing database connection: connected to ${mongoose.connection.name}, expected ${expectedDatabase}`,
    );
  }

  console.log(`MongoDB connected successfully to ${expectedDatabase}`);
};

export default connectDB;
