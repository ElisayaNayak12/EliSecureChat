import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { concat, fromUtf8, random, utf8 } from "@secure-chat/crypto";

/*
 * Everything this device knows (keys, messages, files) is stored here, encrypted with AES-256-GCM.
 * With a passcode set, the vault key itself is encrypted under it, so the data on disk is
 * unreadable until the passcode is typed.
 */

type LockRecord = { raw: Uint8Array } | { salt: Uint8Array; rounds: number; wrapped: Uint8Array };
interface Schema extends DBSchema {
  meta: { key: string; value: LockRecord };
  kv: { key: string; value: Uint8Array };
  messages: { key: string; value: { id: string; data: Uint8Array } };
  files: { key: string; value: Uint8Array };
}

const DB_NAME = "eli-secure-chat";
const PBKDF2_ROUNDS = 600_000;

const aesKey = (raw: Uint8Array) => crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);

async function seal(key: CryptoKey, bytes: Uint8Array): Promise<Uint8Array> {
  const iv = random(12);
  return concat(iv, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, bytes as BufferSource)));
}
async function unseal(key: CryptoKey, sealed: Uint8Array): Promise<Uint8Array> {
  const iv = sealed.subarray(0, 12) as BufferSource;
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, sealed.subarray(12) as BufferSource));
}
async function passcodeKey(passcode: string, salt: Uint8Array, rounds: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", utf8(passcode.normalize("NFKC")) as BufferSource, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: rounds },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export type Changes = {
  kv?: Record<string, unknown>;
  messages?: { id: string }[];
  deleteMessages?: string[];
  deleteKv?: string[];
  deleteFiles?: string[];
};

export class Vault {
  private key!: CryptoKey;
  private raw!: Uint8Array;
  hasPasscode = false;

  private constructor(private readonly db: IDBPDatabase<Schema>) {}

  static async connect(): Promise<{ vault: Vault; state: "empty" | "locked" | "open" }> {
    const db = await openDB<Schema>(DB_NAME, 1, {
      upgrade(d) {
        d.createObjectStore("meta");
        d.createObjectStore("kv");
        d.createObjectStore("messages", { keyPath: "id" });
        d.createObjectStore("files");
      },
    });
    const vault = new Vault(db);
    const lock = await db.get("meta", "lock");
    if (!lock) return { vault, state: "empty" };
    if ("raw" in lock) {
      await vault.use(lock.raw);
      return { vault, state: "open" };
    }
    vault.hasPasscode = true;
    return { vault, state: "locked" };
  }

  private async use(raw: Uint8Array) {
    this.raw = raw;
    this.key = await aesKey(raw);
  }

  async create() {
    await this.wipe();
    const raw = random(32);
    await this.db.put("meta", { raw }, "lock");
    await this.use(raw);
  }

  async unlock(passcode: string): Promise<boolean> {
    const lock = await this.db.get("meta", "lock");
    if (!lock || "raw" in lock) return true;
    try {
      await this.use(await unseal(await passcodeKey(passcode, lock.salt, lock.rounds), lock.wrapped));
      return true;
    } catch {
      return false;
    }
  }

  async setPasscode(passcode: string | null) {
    if (passcode === null) {
      await this.db.put("meta", { raw: this.raw }, "lock");
    } else {
      const salt = random(16);
      const wrapped = await seal(await passcodeKey(passcode, salt, PBKDF2_ROUNDS), this.raw);
      await this.db.put("meta", { salt, rounds: PBKDF2_ROUNDS, wrapped }, "lock");
    }
    this.hasPasscode = passcode !== null;
  }

  private open = async <T>(sealed: Uint8Array) => JSON.parse(fromUtf8(await unseal(this.key, sealed))) as T;

  async loadKv(): Promise<Map<string, unknown>> {
    const [keys, values] = await Promise.all([this.db.getAllKeys("kv"), this.db.getAll("kv")]);
    return new Map(await Promise.all(keys.map(async (k, i) => [k, await this.open(values[i])] as const)));
  }
  async loadMessages<T>(): Promise<T[]> {
    return Promise.all((await this.db.getAll("messages")).map((m) => this.open<T>(m.data)));
  }

  /** Applies all changes in one transaction, so ratchet state and messages can't drift apart. */
  async commit(changes: Changes) {
    const sealJson = (value: unknown) => seal(this.key, utf8(JSON.stringify(value)));
    const kv = await Promise.all(Object.entries(changes.kv ?? {}).map(async ([k, v]) => [k, await sealJson(v)] as const));
    const messages = await Promise.all((changes.messages ?? []).map(async (m) => ({ id: m.id, data: await sealJson(m) })));
    const tx = this.db.transaction(["kv", "messages", "files"], "readwrite");
    for (const [k, v] of kv) void tx.objectStore("kv").put(v, k);
    for (const k of changes.deleteKv ?? []) void tx.objectStore("kv").delete(k);
    for (const m of messages) void tx.objectStore("messages").put(m);
    for (const id of changes.deleteMessages ?? []) void tx.objectStore("messages").delete(id);
    for (const id of changes.deleteFiles ?? []) void tx.objectStore("files").delete(id);
    await tx.done;
  }

  async putFile(id: string, bytes: Uint8Array) {
    await this.db.put("files", await seal(this.key, bytes), id);
  }
  async getFile(id: string): Promise<Uint8Array | null> {
    const sealed = await this.db.get("files", id);
    return sealed ? unseal(this.key, sealed) : null;
  }

  async wipe() {
    const tx = this.db.transaction(["meta", "kv", "messages", "files"], "readwrite");
    for (const name of ["meta", "kv", "messages", "files"] as const) void tx.objectStore(name).clear();
    await tx.done;
    this.hasPasscode = false;
  }
}
