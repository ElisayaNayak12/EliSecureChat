import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  HttpCode,
  Inject,
  Ip,
  Post,
  UnauthorizedException,
} from "@nestjs/common";
import { AllowPending, Me, Public } from "./common/auth.guard";
import { config } from "./common/config";
import { type Input, schemas, Valid } from "./common/schemas";
import { checkPassword, hashPassword, rateLimit, verifyEd25519 } from "./common/security";
import { Realtime } from "./realtime.gateway";
import { type Auth, Store } from "./store/store";

/** Rejects any device whose certificate wasn't made with the account key (i.e. the recovery key). */
function requireCertified(e: Input<"enrol">, accountKey: string) {
  const { device: d, keys } = e;
  const ok =
    verifyEd25519(d.cert, `EliSecure/device/v1|${d.id}|${d.sign}|${d.dh}`, accountKey) &&
    verifyEd25519(keys.spk.sig, `EliSecure/spk/v1|${keys.spk.id}|${keys.spk.pub}`, d.sign) &&
    verifyEd25519(keys.kem.sig, `EliSecure/kem/v1|${keys.kem.id}|${keys.kem.pub}`, d.sign);
  if (!ok) throw new BadRequestException("DEVICE_NOT_CERTIFIED");
}

@Controller("auth")
export class AuthController {
  constructor(
    @Inject(Store) private readonly store: Store,
    @Inject(Realtime) private readonly realtime: Realtime,
  ) {}

  @Public()
  @Post("register")
  async register(@Ip() ip: string, @Body(new Valid(schemas.register)) input: Input<"register">) {
    rateLimit(`register:${ip}`, 10, 3600);
    requireCertified(input, input.accountKey);
    const password = await hashPassword(input.password);
    if (this.store.userByName(input.username)) throw new ConflictException("USERNAME_TAKEN");
    if (this.store.deviceExists(input.device.id)) throw new ConflictException("DEVICE_EXISTS");
    const { token, userId } = this.store.createUser(input, password);
    return { token, userId };
  }

  private async passwordUser(ip: string, username: string, password: string) {
    rateLimit(`login:${ip}`, 60, 900);
    rateLimit(`login:${ip}:${username}`, 10, 900);
    const user = this.store.userByName(username);
    if (!(await checkPassword(password, user?.password))) throw new UnauthorizedException("WRONG_CREDENTIALS");
    return user!;
  }

  @Public()
  @Post("login")
  @HttpCode(200)
  async login(@Ip() ip: string, @Body(new Valid(schemas.login)) input: Input<"login">) {
    const user = await this.passwordUser(ip, input.username, input.password);
    if (user.suspended) throw new ForbiddenException({ message: "SUSPENDED", reason: user.suspended });
    const { token } = this.store.createSession(user.id, null);
    return { token, userId: user.id, accountKey: user.account_key };
  }

  @AllowPending()
  @Post("enrol")
  enrol(@Me() auth: Auth, @Body(new Valid(schemas.enrol)) input: Input<"enrol">) {
    if (auth.deviceId) throw new ConflictException("ALREADY_ENROLLED");
    requireCertified(input, this.store.user(auth.userId)!.account_key);
    if (this.store.deviceExists(input.device.id)) throw new ConflictException("DEVICE_EXISTS");
    if (this.store.devices(auth.userId).length >= config.maxDevices) throw new ConflictException("TOO_MANY_DEVICES");
    this.store.enrolDevice(auth, input);
    this.realtime.deviceAdded(auth.userId);
    return { ok: true };
  }

  @AllowPending()
  @Post("reset-identity")
  resetIdentity(@Me() auth: Auth, @Body(new Valid(schemas.resetIdentity)) input: Input<"resetIdentity">) {
    if (auth.deviceId) throw new ConflictException("ALREADY_ENROLLED");
    requireCertified(input, input.accountKey);
    if (this.store.deviceExists(input.device.id)) throw new ConflictException("DEVICE_EXISTS");
    for (const id of this.store.resetIdentity(auth, input)) this.realtime.kickDevice(id);
    return { ok: true };
  }

  /** Forgot password: prove you hold the recovery key by signing a one-time challenge. */
  @Public()
  @Post("recover/start")
  @HttpCode(200)
  recoverStart(@Ip() ip: string, @Body(new Valid(schemas.recoverStart)) input: Input<"recoverStart">) {
    rateLimit(`recover:${ip}`, 20, 900);
    return { nonce: this.store.startRecovery(input.username) };
  }

  @Public()
  @Post("recover/finish")
  @HttpCode(200)
  async recoverFinish(@Ip() ip: string, @Body(new Valid(schemas.recoverFinish)) input: Input<"recoverFinish">) {
    rateLimit(`recover:${ip}`, 20, 900);
    const fresh = this.store.takeRecovery(input.nonce, input.username);
    const user = this.store.userByName(input.username);
    const signed = !!user && verifyEd25519(input.signature, `EliSecure/recover/v1|${input.username}|${input.nonce}`, user.account_key);
    if (!fresh || !signed) throw new UnauthorizedException("WRONG_RECOVERY_KEY");
    this.store.setPassword(user.id, await hashPassword(input.password));
    return { ok: true };
  }

  @Public()
  @Post("appeal")
  async appeal(@Ip() ip: string, @Body(new Valid(schemas.appeal)) input: Input<"appeal">) {
    const user = await this.passwordUser(ip, input.username, input.password);
    if (!user.suspended) throw new BadRequestException("NOT_SUSPENDED");
    if (!this.store.addAppeal(user.id, input.reason)) throw new ConflictException("APPEAL_ALREADY_OPEN");
    return { ok: true };
  }

  @Post("password")
  @HttpCode(200)
  async password(@Me() auth: Auth, @Ip() ip: string, @Body(new Valid(schemas.changePassword)) input: Input<"changePassword">) {
    const user = this.store.user(auth.userId)!;
    await this.passwordUser(ip, user.username, input.current);
    this.store.setPassword(user.id, await hashPassword(input.next));
    return { ok: true };
  }

  @AllowPending()
  @Post("logout")
  @HttpCode(200)
  logout(@Me() auth: Auth) {
    this.store.endSession(auth);
    this.realtime.changed([auth.userId]);
    return { ok: true };
  }

  @Post("delete-account")
  @HttpCode(200)
  async deleteAccount(@Me() auth: Auth, @Ip() ip: string, @Body(new Valid(schemas.confirm)) input: Input<"confirm">) {
    const user = this.store.user(auth.userId)!;
    await this.passwordUser(ip, user.username, input.password);
    const peers = this.store.peersOf(auth.userId);
    this.store.deleteUser(auth.userId);
    this.realtime.kickUser(auth.userId);
    this.realtime.changed(peers);
    return { ok: true };
  }
}
