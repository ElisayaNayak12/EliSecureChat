import { Inject } from "@nestjs/common";
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import { config } from "./common/config";
import { schemas } from "./common/schemas";
import { type Auth, type Delivery, Store } from "./store/store";

/** Push channel. A socket is bound to one authenticated device; clients never state who they are. */
@WebSocketGateway({ maxHttpBufferSize: 10_000, cors: { origin: config.allowedOrigins } })
export class Realtime implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() private readonly server!: Server;
  private readonly online = new Map<string, number>();

  constructor(@Inject(Store) private readonly store: Store) {}

  handleConnection(client: Socket) {
    const token = client.handshake.auth?.token;
    const auth = typeof token === "string" ? this.store.session(token) : null;
    if (!auth?.deviceId) {
      client.emit("signed-out");
      client.disconnect(true);
      return;
    }
    client.data.auth = auth;
    void client.join([`device:${auth.deviceId}`, `user:${auth.userId}`]);
    this.store.touch(auth);
    const count = (this.online.get(auth.userId) ?? 0) + 1;
    this.online.set(auth.userId, count);
    if (count === 1) this.announce(auth.userId);
    client.emit("ready");
  }

  handleDisconnect(client: Socket) {
    const auth = client.data.auth as Auth | undefined;
    if (!auth) return;
    const count = (this.online.get(auth.userId) ?? 1) - 1;
    if (count > 0) {
      this.online.set(auth.userId, count);
      return;
    }
    this.online.delete(auth.userId);
    if (!this.store.user(auth.userId)) return;
    this.store.touch(auth);
    this.announce(auth.userId);
  }

  @SubscribeMessage("typing")
  typing(@ConnectedSocket() client: Socket, @MessageBody() raw: unknown) {
    const input = schemas.typing.safeParse(raw);
    const auth = client.data.auth as Auth | undefined;
    if (!auth || !input.success) return;
    const chat = this.store.chatFor(input.data.chatId, auth.userId);
    for (const m of chat?.members ?? []) {
      if (m.id === auth.userId || this.store.hasBlocked(m.id, auth.userId)) continue;
      this.server.to(`user:${m.id}`).emit("typing", { chatId: chat!.id, userId: auth.userId, on: input.data.on });
    }
  }

  presence(userId: string, viewer: string) {
    const user = this.store.user(userId);
    if (!user?.show_last_seen || this.store.hasBlocked(userId, viewer)) return { userId, online: false, lastSeen: null };
    return { userId, online: this.online.has(userId), lastSeen: user.last_seen };
  }
  announce(userId: string) {
    for (const peer of this.store.peersOf(userId)) this.server.to(`user:${peer}`).emit("presence", this.presence(userId, peer));
  }
  deliver(deliveries: Delivery[], deviceIds: string[]) {
    deliveries.forEach((d, i) => this.server.to(`device:${deviceIds[i]}`).emit("message", d));
  }
  /** Tells people their chat list or a contact's profile changed. */
  changed(userIds: string[]) {
    for (const id of new Set(userIds)) this.server.to(`user:${id}`).emit("changed");
  }
  deviceAdded(userId: string) {
    this.server.to(`user:${userId}`).emit("devices");
  }
  kickDevice(deviceId: string) {
    this.server.to(`device:${deviceId}`).emit("signed-out");
    this.server.in(`device:${deviceId}`).disconnectSockets(true);
  }
  kickUser(userId: string) {
    this.server.to(`user:${userId}`).emit("signed-out");
    this.server.in(`user:${userId}`).disconnectSockets(true);
  }
}
