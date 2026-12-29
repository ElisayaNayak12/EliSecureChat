import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Patch, Post, Put, Query } from "@nestjs/common";
import { type DeviceAuth, Me } from "./common/auth.guard";
import { type Input, schemas, Valid } from "./common/schemas";
import { rateLimit } from "./common/security";
import { Realtime } from "./realtime.gateway";
import { Store, type UserRow } from "./store/store";

/** What other people may see. */
export const card = (u: UserRow) => ({ id: u.id, username: u.username, name: u.name, about: u.about, avatar: u.avatar });

@Controller()
export class UsersController {
  constructor(
    @Inject(Store) private readonly store: Store,
    @Inject(Realtime) private readonly realtime: Realtime,
  ) {}

  @Get("me")
  me(@Me() auth: DeviceAuth) {
    const user = this.store.user(auth.userId)!;
    return {
      ...card(user),
      accountKey: user.account_key,
      showLastSeen: !!user.show_last_seen,
      deviceId: auth.deviceId,
      oneTimeKeys: this.store.oneTimeKeyCount(auth.deviceId),
      blocked: this.store.blockedBy(auth.userId),
    };
  }

  @Patch("me")
  update(@Me() auth: DeviceAuth, @Body(new Valid(schemas.profile)) input: Input<"profile">) {
    this.store.updateProfile(auth.userId, input);
    this.realtime.changed([auth.userId, ...this.store.peersOf(auth.userId)]);
    if (input.showLastSeen !== undefined) this.realtime.announce(auth.userId);
    return this.me(auth);
  }

  @Put("me/keys")
  keys(@Me() auth: DeviceAuth, @Body(new Valid(schemas.keys)) input: Input<"keys">) {
    this.store.setSignedKeys(auth.deviceId, input);
    if (this.store.oneTimeKeyCount(auth.deviceId) < 200) this.store.addOneTimeKeys(auth.deviceId, input.otks ?? []);
    return { oneTimeKeys: this.store.oneTimeKeyCount(auth.deviceId) };
  }

  @Get("me/devices")
  devices(@Me() auth: DeviceAuth) {
    return this.store.devices(auth.userId).map((d) => ({
      id: d.id, label: d.label, created: d.created, lastSeen: d.last_seen, current: d.id === auth.deviceId,
    }));
  }

  @Delete("me/devices/:id")
  removeDevice(@Me() auth: DeviceAuth, @Param("id", new Valid(schemas.id)) id: string) {
    if (!this.store.removeDevice(auth.userId, id)) throw new NotFoundException("DEVICE_NOT_FOUND");
    this.realtime.kickDevice(id);
    return { ok: true };
  }

  /** Exact usernames only. There is no way to browse or search the people on this server. */
  @Get("users/lookup")
  lookup(@Me() auth: DeviceAuth, @Query("username") raw: string) {
    rateLimit(`lookup:${auth.userId}`, 40, 60);
    const user = this.store.userByName(String(raw ?? "").trim().toLowerCase());
    if (!user || user.suspended || this.store.hasBlocked(user.id, auth.userId)) throw new NotFoundException("USER_NOT_FOUND");
    return card(user);
  }

  private requirePeer(auth: DeviceAuth, id: string) {
    if (id !== auth.userId && !this.store.peersOf(auth.userId).includes(id)) throw new ForbiddenException("NOT_A_CONTACT");
  }

  @Get("users/:id/keys")
  userKeys(@Me() auth: DeviceAuth, @Param("id", new Valid(schemas.id)) id: string) {
    this.requirePeer(auth, id);
    return {
      accountKey: this.store.user(id)!.account_key,
      devices: this.store.devices(id).map(({ id: device, sign, dh, cert }) => ({ id: device, sign, dh, cert })),
    };
  }

  @Post("users/:id/claim")
  @HttpCode(200)
  claim(@Me() auth: DeviceAuth, @Param("id", new Valid(schemas.id)) id: string, @Body(new Valid(schemas.claim)) input: Input<"claim">) {
    this.requirePeer(auth, id);
    rateLimit(`claim:${auth.userId}:${id}`, 30, 3600); // stops anyone draining a person's one-time keys
    return this.store.claimBundles(id, input.deviceIds);
  }

  @Post("users/:id/block")
  @HttpCode(200)
  block(@Me() auth: DeviceAuth, @Param("id", new Valid(schemas.id)) id: string) {
    if (!this.store.user(id) || id === auth.userId) throw new NotFoundException("USER_NOT_FOUND");
    this.store.setBlock(auth.userId, id, true);
    this.realtime.announce(auth.userId);
    return { ok: true };
  }

  @Delete("users/:id/block")
  unblock(@Me() auth: DeviceAuth, @Param("id", new Valid(schemas.id)) id: string) {
    this.store.setBlock(auth.userId, id, false);
    this.realtime.announce(auth.userId);
    return { ok: true };
  }
}
