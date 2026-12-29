import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
} from "@nestjs/common";
import { type DeviceAuth, Me } from "./common/auth.guard";
import { config } from "./common/config";
import { type Input, schemas, Valid } from "./common/schemas";
import { rateLimit } from "./common/security";
import { Realtime } from "./realtime.gateway";
import { Store } from "./store/store";
import { card } from "./users.controller";

@Controller()
export class ChatsController {
  constructor(
    @Inject(Store) private readonly store: Store,
    @Inject(Realtime) private readonly realtime: Realtime,
  ) {}

  @Get("chats")
  list(@Me() auth: DeviceAuth) {
    const chats = this.store.chatsOf(auth.userId);
    const ids = new Set(chats.flatMap((c) => c.members.map((m) => m.id)));
    ids.delete(auth.userId);
    return {
      chats,
      people: [...ids].map((id) => ({ ...card(this.store.user(id)!), presence: this.realtime.presence(id, auth.userId) })),
    };
  }

  @Post("chats")
  create(@Me() auth: DeviceAuth, @Body(new Valid(schemas.createChat)) input: Input<"createChat">) {
    rateLimit(`chat:${auth.userId}`, 60, 3600);
    const others = input.type === "direct" ? [input.userId] : [...new Set(input.memberIds)].filter((id) => id !== auth.userId);
    if (others.length === 0) throw new BadRequestException("GROUP_NEEDS_MEMBERS");
    for (const id of others) {
      if (id === auth.userId || !this.store.user(id) || this.store.hasBlocked(id, auth.userId)) throw new NotFoundException("USER_NOT_FOUND");
    }
    const chat = input.type === "direct" ? this.store.directChat(auth.userId, others[0]) : this.store.groupChat(auth.userId, others);
    this.realtime.changed([auth.userId, ...others]);
    return chat;
  }

  private requireChat(id: string, userId: string) {
    const chat = this.store.chatFor(id, userId);
    if (!chat) throw new NotFoundException("CHAT_NOT_FOUND");
    return chat;
  }
  private requireGroupAdmin(id: string, userId: string) {
    const chat = this.requireChat(id, userId);
    if (chat.type !== "group" || !chat.members.find((m) => m.id === userId)?.admin) throw new ForbiddenException("ADMINS_ONLY");
    return chat;
  }

  @Post("chats/:id/members")
  addMember(@Me() auth: DeviceAuth, @Param("id", new Valid(schemas.id)) id: string, @Body(new Valid(schemas.member)) input: Input<"member">) {
    const chat = this.requireGroupAdmin(id, auth.userId);
    if (!this.store.user(input.userId) || this.store.hasBlocked(input.userId, auth.userId)) throw new NotFoundException("USER_NOT_FOUND");
    if (chat.members.length >= config.maxGroupSize) throw new ConflictException("GROUP_FULL");
    this.store.addMember(id, input.userId);
    this.realtime.changed([...chat.members.map((m) => m.id), input.userId]);
    return this.store.chat(id);
  }

  @Delete("chats/:id/members/:userId")
  removeMember(
    @Me() auth: DeviceAuth,
    @Param("id", new Valid(schemas.id)) id: string,
    @Param("userId", new Valid(schemas.id)) userId: string,
  ) {
    const chat = userId === auth.userId ? this.requireChat(id, auth.userId) : this.requireGroupAdmin(id, auth.userId);
    if (chat.type !== "group") throw new BadRequestException("NOT_A_GROUP");
    if (!chat.members.some((m) => m.id === userId)) throw new NotFoundException("USER_NOT_FOUND");
    this.store.removeMember(id, userId);
    this.realtime.changed(chat.members.map((m) => m.id));
    return { ok: true };
  }

  /**
   * Accepts one ciphertext plus one envelope per recipient device. The device list must match
   * exactly; otherwise the sender's app is told to refresh it and re-check certificates.
   */
  @Post("messages")
  @HttpCode(200)
  send(@Me() auth: DeviceAuth, @Body(new Valid(schemas.send)) input: Input<"send">) {
    rateLimit(`send:${auth.userId}`, 300, 60);
    const chat = this.requireChat(input.chatId, auth.userId);
    const already = this.store.messageTime(input.id, auth.deviceId);
    if (already) return { ts: already };
    let targets = chat.members.map((m) => m.id);
    if (input.to) targets = targets.filter((id) => id === auth.userId || input.to!.includes(id));
    if (chat.type === "direct" && targets.some((id) => this.store.hasBlocked(id, auth.userId))) throw new ForbiddenException("BLOCKED");
    const expected = new Set(targets.flatMap((id) => this.store.devices(id).map((d) => d.id)));
    expected.delete(auth.deviceId);
    const given = Object.keys(input.keys);
    if (given.length !== expected.size || given.some((id) => !expected.has(id))) throw new ConflictException("DEVICES_CHANGED");
    const deliveries = this.store.enqueue(auth, input);
    this.realtime.deliver(deliveries, given);
    return { ts: deliveries[0]?.ts ?? Date.now() };
  }

  @Get("messages/pending")
  pending(@Me() auth: DeviceAuth) {
    return this.store.pending(auth.deviceId);
  }

  @Post("messages/ack")
  @HttpCode(200)
  ack(@Me() auth: DeviceAuth, @Body(new Valid(schemas.ack)) input: Input<"ack">) {
    this.store.ack(auth.deviceId, input.ids);
    return { ok: true };
  }
}
