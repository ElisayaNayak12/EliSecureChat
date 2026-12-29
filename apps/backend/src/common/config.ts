import { randomBytes } from "crypto";
import { existsSync } from "fs";
import { resolve } from "path";

const backendRoot = resolve(__dirname, "../..");
const envFile = resolve(backendRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const generatedPassword = process.env.ADMIN_PASSWORD ? null : randomBytes(12).toString("base64url");

export const config = {
  port: Number(process.env.PORT ?? 3000),
  dataDir: resolve(process.env.DATA_DIR || resolve(backendRoot, "data")),
  webDist: resolve(backendRoot, "../web/dist"),
  adminUsername: process.env.ADMIN_USERNAME || "admin",
  adminPassword: process.env.ADMIN_PASSWORD || generatedPassword!,
  generatedPassword,
  trustProxy: process.env.TRUST_PROXY === "1",
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean),
  rateLimits: !(process.env.NODE_ENV === "test" && process.env.RATE_LIMIT === "off"),
  sessionDays: 90,
  /** Undelivered messages and files are deleted after this long; delivered messages immediately. */
  retentionDays: 30,
  maxFileBytes: 50 * 1024 * 1024,
  maxGroupSize: 64,
  maxDevices: 6,
};
