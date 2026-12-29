import "reflect-metadata";
import { existsSync } from "fs";
import { join } from "path";
import { Controller, Get, Module } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import express, { type NextFunction, type Request, type Response } from "express";
import { AdminController } from "./admin.controller";
import { AuthController } from "./auth.controller";
import { ChatsController } from "./chats.controller";
import { AuthGuard, Public } from "./common/auth.guard";
import { config } from "./common/config";
import { FilesController } from "./files.controller";
import { Realtime } from "./realtime.gateway";
import { Store } from "./store/store";
import { UsersController } from "./users.controller";

@Controller("health")
class HealthController {
  @Public()
  @Get()
  check() {
    return { ok: true };
  }
}

@Module({
  controllers: [HealthController, AuthController, UsersController, ChatsController, FilesController, AdminController],
  providers: [Store, Realtime, { provide: APP_GUARD, useClass: AuthGuard }],
})
class AppModule {}

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' blob: data:",
  "media-src blob:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: ["error", "warn"] });
  app.set("trust proxy", config.trustProxy ? 1 : false);
  app.disable("x-powered-by");
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", config.allowedOrigins.length ? "cross-origin" : "same-origin");
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
    if (req.path.startsWith("/api")) res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api", express.json({ limit: "600kb" }));
  if (config.allowedOrigins.length) app.enableCors({ origin: config.allowedOrigins });
  app.setGlobalPrefix("api");
  if (existsSync(config.webDist)) {
    app.useStaticAssets(config.webDist, {
      setHeaders: (res: Response, path: string) =>
        res.setHeader("Cache-Control", /[\\/]assets[\\/]/.test(path) ? "public, max-age=31536000, immutable" : "no-cache"),
    });
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== "GET" || /^\/(api|socket\.io)(\/|$)/.test(req.path)) return next();
      res.sendFile(join(config.webDist, "index.html"));
    });
  }
  app.enableShutdownHooks();
  return app;
}
