import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { type Auth, Store } from "../store/store";

/** Every route needs a signed-in, enrolled device unless it says otherwise. */
type Access = "public" | "pending" | "admin";
const ACCESS = "access";
export const Public = () => SetMetadata(ACCESS, "public" satisfies Access);
/** Signed in with a password, but this device hasn't been certified yet. */
export const AllowPending = () => SetMetadata(ACCESS, "pending" satisfies Access);
export const AdminOnly = () => SetMetadata(ACCESS, "admin" satisfies Access);

type AuthedRequest = Request & { auth?: Auth };
export const Me = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().auth);
export type DeviceAuth = Auth & { deviceId: string };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(Store) private readonly store: Store,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (ctx.getType() !== "http") return true; // sockets authenticate once, on connect
    const access = this.reflector.getAllAndOverride<Access>(ACCESS, [ctx.getHandler(), ctx.getClass()]);
    if (access === "public") return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!token) throw new UnauthorizedException("SIGN_IN_REQUIRED");
    if (access === "admin") {
      if (!this.store.adminSession(token)) throw new UnauthorizedException("ADMIN_SIGN_IN_REQUIRED");
      return true;
    }
    const auth = this.store.session(token);
    if (!auth) throw new UnauthorizedException("SIGN_IN_REQUIRED");
    if (!auth.deviceId && access !== "pending") throw new ForbiddenException("DEVICE_NOT_ENROLLED");
    req.auth = auth;
    return true;
  }
}
