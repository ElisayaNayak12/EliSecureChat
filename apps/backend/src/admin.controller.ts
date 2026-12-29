import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Ip, NotFoundException, Param, Post, UnauthorizedException } from "@nestjs/common";
import { AdminOnly, Public } from "./common/auth.guard";
import { config } from "./common/config";
import { type Input, schemas, Valid } from "./common/schemas";
import { checkPassword, hashPassword, rateLimit } from "./common/security";
import { Realtime } from "./realtime.gateway";
import { Store } from "./store/store";

@AdminOnly()
@Controller("admin")
export class AdminController {
  private readonly passwordHash = hashPassword(config.adminPassword);

  constructor(
    @Inject(Store) private readonly store: Store,
    @Inject(Realtime) private readonly realtime: Realtime,
  ) {}

  @Public()
  @Post("login")
  @HttpCode(200)
  async login(@Ip() ip: string, @Body(new Valid(schemas.adminLogin)) input: Input<"adminLogin">) {
    rateLimit(`admin:${ip}`, 10, 900);
    const ok = await checkPassword(input.password, await this.passwordHash);
    if (!ok || input.username !== config.adminUsername) throw new UnauthorizedException("WRONG_CREDENTIALS");
    return { token: this.store.createAdminSession() };
  }

  @Post("logout")
  @HttpCode(200)
  logout(@Headers("authorization") header: string) {
    this.store.endAdminSession(header.slice(7));
    return { ok: true };
  }

  @Get("overview")
  overview() {
    return this.store.overview();
  }

  @Get("users")
  users() {
    return this.store.adminUsers();
  }

  @Post("users/:id/suspend")
  @HttpCode(200)
  suspend(@Param("id", new Valid(schemas.id)) id: string, @Body(new Valid(schemas.suspend)) input: Input<"suspend">) {
    if (!this.store.suspend(id, input.reason)) throw new NotFoundException("USER_NOT_FOUND");
    this.realtime.kickUser(id);
    return { ok: true };
  }

  @Post("users/:id/restore")
  @HttpCode(200)
  restore(@Param("id", new Valid(schemas.id)) id: string) {
    if (!this.store.suspend(id, null)) throw new NotFoundException("USER_NOT_FOUND");
    return { ok: true };
  }

  @Delete("users/:id")
  remove(@Param("id", new Valid(schemas.id)) id: string) {
    if (!this.store.user(id)) throw new NotFoundException("USER_NOT_FOUND");
    const peers = this.store.peersOf(id);
    this.store.deleteUser(id);
    this.realtime.kickUser(id);
    this.realtime.changed(peers);
    return { ok: true };
  }

  @Get("appeals")
  appeals() {
    return this.store.appeals();
  }

  @Post("appeals/:id/:decision")
  @HttpCode(200)
  resolve(@Param("id", new Valid(schemas.id)) id: string, @Param("decision") decision: string) {
    if (!["approve", "decline"].includes(decision) || !this.store.resolveAppeal(id, decision === "approve")) {
      throw new NotFoundException("APPEAL_NOT_FOUND");
    }
    return { ok: true };
  }
}
