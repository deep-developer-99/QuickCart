import dotenv from "dotenv";

const mode =
  process.env.NODE_ENV === "production"
    ? "production"
    : process.env.QUICKCART_ENV === "staging"
      ? "staging"
      : "development";
if (!["development", "staging", "production"].includes(mode)) {
  throw new Error(`Unsupported QUICKCART_ENV: ${mode}`);
}

process.env.QUICKCART_ENV = mode;
process.env.NODE_ENV = mode;
const envFile = mode === "staging" ? ".env.staging" : ".env";
dotenv.config({ path: envFile, override: mode !== "production" });
process.env.QUICKCART_ENV = mode;
process.env.NODE_ENV = mode;

// Set these before loading models so startup cannot create collections or indexes.
const mongoose = require("mongoose");
mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

const http = require("http") as typeof import("http");
const app = require("./app").default;
const connectDB = require("./config/db").default as () => Promise<void>;

const PORT = Number(process.env.PORT) || (mode === "staging" ? 5002 : 5000);
const HOST =
  mode === "staging" && process.env.STAGING_BIND_HOST !== "0.0.0.0"
    ? "127.0.0.1"
    : "0.0.0.0";

const startServer = async (): Promise<void> => {
  await connectDB();
  const server = http.createServer(app);
  server.listen(PORT, HOST, () => {
    console.log(`Server running in ${mode} mode on http://${HOST}:${PORT}`);
  });
};

void startServer().catch((error: unknown) => {
  console.error(
    "Server startup failed:",
    error instanceof Error ? error.message : "Unknown error",
  );
  process.exit(1);
});
