import type { DeviceIdentity, Session } from "@secure-chat/crypto";

export type Card = { id: string; username: string; name: string; about: string; avatar: string };
export type Presence = { online: boolean; lastSeen: number | null };

export type Person = Card & {
  presence?: Presence;
  /** Account key we trust for this person. Pinned the first time we see it. */
  key: string | null;
  verified: boolean;
  /** Their key changed and you haven't acknowledged it yet. Sending is paused. */
  keyChanged: boolean;
  devices: DeviceIdentity[] | null;
};

export type SessionSet = { account: string; list: Session[] };

export type Chat = {
  id: string;
  type: "direct" | "group";
  members: { id: string; admin: boolean }[];
  created: number;
  title: string;
  /** Seconds before messages disappear after being read. 0 = off. */
  timer: number;
  pinned: string | null;
  muted: boolean;
  onTop: boolean;
  archived: boolean;
  /** False while this is a message request from someone new. */
  accepted: boolean;
  hidden: boolean;
  /** No longer on the server: you left, were removed, or they deleted their account. */
  gone: boolean;
  eraseAskedBy: string | null;
  draft: string;
};

export type FileRef = {
  id: string;
  key: string;
  name: string;
  mime: string;
  size: number;
  width?: number;
  height?: number;
  /** Voice messages. */
  voice?: { seconds: number; peaks: number[] };
};

export type Message = {
  id: string;
  chatId: string;
  from: string;
  ts: number;
  text: string;
  /** Set for local notices such as "Asha changed the timer". */
  notice?: "info" | "key";
  file?: FileRef;
  reply?: string;
  edited?: boolean;
  deleted?: boolean;
  reactions: Record<string, string>;
  status: "sending" | "sent" | "failed";
  delivered: string[];
  read: string[];
  seen: boolean;
  ttl?: number;
  expireAt?: number;
};

export type CallSignal =
  | { t: "call"; call: string; op: "offer"; sdp: string; video: boolean }
  | { t: "call"; call: string; op: "answer"; sdp: string }
  | { t: "call"; call: string; op: "end" | "decline" | "busy" };

/** Everything that travels inside the encryption. The server sees none of it. */
export type Payload =
  | { t: "msg"; text: string; file?: FileRef; reply?: string; ttl?: number }
  | { t: "edit"; id: string; text: string }
  | { t: "delete"; id: string }
  | { t: "react"; id: string; emoji: string | null }
  | { t: "receipt"; kind: "delivered" | "read"; ids: string[] }
  | { t: "timer"; seconds: number }
  | { t: "pin"; id: string | null }
  | { t: "title"; title: string }
  /** Sent only to your own devices, so a newly added one knows your chats, group names and verified contacts. */
  | { t: "sync"; chat: Pick<Chat, "accepted" | "title" | "timer" | "muted" | "onTop" | "archived">; peer?: { key: string; verified: boolean } }
  | { t: "erase"; op: "ask" | "yes" | "no" }
  | CallSignal;

export type Settings = {
  theme: "system" | "light" | "dark";
  readReceipts: boolean;
  typing: boolean;
  notifications: boolean;
  /** Cover the chats whenever the window loses focus. */
  curtain: boolean;
  /** Minutes in the background before the app locks. Only with a passcode. */
  autoLock: number;
};

export type Account = {
  token: string;
  userId: string;
  username: string;
  name: string;
  about: string;
  avatar: string;
  showLastSeen: boolean;
  blocked: string[];
  settings: Settings;
};
