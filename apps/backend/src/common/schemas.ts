import { BadRequestException, type PipeTransform } from "@nestjs/common";
import { z } from "zod";

export class Valid<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}
  transform(value: unknown): z.infer<T> {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    throw new BadRequestException(`INVALID_INPUT: ${result.error.issues[0].path.join(".") || "body"}`);
  }
}

const base64url = (bytes: number) => z.string().length(Math.ceil((bytes * 4) / 3)).regex(/^[A-Za-z0-9_-]+$/);
const id = z.uuid();
const keyId = z.number().int().min(1).max(2 ** 31);

const username = z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{2,23}$/);
const password = z.string().min(10).max(200);
const loginPassword = z.string().min(1).max(200);
const name = z.string().trim().min(1).max(48);

const device = z.object({ id, sign: base64url(32), dh: base64url(32), cert: base64url(64), label: z.string().trim().min(1).max(60) });
const signedKeys = z.object({
  spk: z.object({ id: keyId, pub: base64url(32), sig: base64url(64) }),
  kem: z.object({ id: keyId, pub: base64url(1184), sig: base64url(64) }),
});
const otks = z.array(z.object({ id: keyId, pub: base64url(32) })).max(100);
const enrol = z.object({ device, keys: signedKeys, otks });

const envelope = z.object({
  sid: base64url(16),
  h: z.object({ dh: base64url(32), pn: z.number().int().min(0), n: z.number().int().min(0) }),
  c: z.string().max(400),
  x: z
    .object({
      from: z.object({ id, sign: base64url(32), dh: base64url(32), cert: base64url(64) }),
      account: base64url(32),
      ek: base64url(32),
      spk: keyId,
      kem: keyId,
      ct: base64url(1088),
      otk: keyId.optional(),
    })
    .optional(),
});

export const schemas = {
  id,
  register: enrol.extend({ username, name, password, accountKey: base64url(32) }),
  login: z.object({ username, password: loginPassword }),
  enrol,
  resetIdentity: enrol.extend({ accountKey: base64url(32) }),
  recoverStart: z.object({ username }),
  recoverFinish: z.object({ username, nonce: z.string().max(64), signature: base64url(64), password }),
  changePassword: z.object({ current: loginPassword, next: password }),
  confirm: z.object({ password: loginPassword }),
  appeal: z.object({ username, password: loginPassword, reason: z.string().trim().min(10).max(1000) }),
  profile: z.object({
    name: name.optional(),
    about: z.string().trim().max(140).optional(),
    avatar: z.string().max(90_000).regex(/^(data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+)?$/).optional(),
    showLastSeen: z.boolean().optional(),
  }),
  keys: signedKeys.partial().extend({ otks: otks.optional() }),
  claim: z.object({ deviceIds: z.array(id).min(1).max(20) }),
  createChat: z.discriminatedUnion("type", [
    z.object({ type: z.literal("direct"), userId: id }),
    z.object({ type: z.literal("group"), memberIds: z.array(id).min(1).max(63) }),
  ]),
  member: z.object({ userId: id }),
  send: z.object({
    id,
    chatId: id,
    body: z.string().max(100_000).regex(/^[A-Za-z0-9_-]+$/),
    keys: z.record(id, envelope),
    /** Limits delivery to these members (used for receipts). */
    to: z.array(id).max(64).optional(),
    /** Seconds the server may hold it (used for call signals). */
    ttl: z.number().int().min(5).max(86400 * 30).optional(),
  }),
  ack: z.object({ ids: z.array(id).min(1).max(500) }),
  adminLogin: z.object({ username: z.string().max(100), password: z.string().max(200) }),
  suspend: z.object({ reason: z.string().trim().min(3).max(300) }),
  typing: z.object({ chatId: id, on: z.boolean() }),
};
export type Input<K extends keyof typeof schemas> = z.infer<(typeof schemas)[K]>;
