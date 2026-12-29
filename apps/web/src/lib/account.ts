import * as c from "@secure-chat/crypto";
import { Api } from "./api";
import type { Account, Settings } from "./types";
import type { Vault } from "./vault";

const DEFAULTS: Settings = { theme: "system", readReceipts: true, typing: true, notifications: false, curtain: false, autoLock: 5 };

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const system = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : "Linux";
  return `${browser} on ${system}`;
}

const enrolment = (device: c.DeviceSecrets) => ({
  device: { ...c.publicDevice(device), label: deviceLabel() },
  keys: c.publicSignedKeys(device),
  otks: c.makeOneTimeKeys(device, 50),
});

async function saveAccount(vault: Vault, token: string, userId: string, username: string, name: string, device: c.DeviceSecrets) {
  const account: Account = {
    token, userId, username, name, about: "", avatar: "", showLastSeen: true, blocked: [], settings: DEFAULTS,
  };
  await vault.create();
  await vault.commit({ kv: { account, device } });
  void navigator.storage?.persist?.();
}

export async function register(vault: Vault, input: { username: string; name: string; password: string; recoveryKey: string }) {
  const account = c.accountFromRecovery(input.recoveryKey);
  const device = c.createDevice(account, crypto.randomUUID());
  const username = input.username.trim().toLowerCase();
  const { token, userId } = await new Api().json<{ token: string; userId: string }>("POST", "/auth/register", {
    username, name: input.name, password: input.password, accountKey: account.pub, ...enrolment(device),
  });
  await saveAccount(vault, token, userId, username, input.name, device);
}

export type PendingLogin = { token: string; userId: string; accountKey: string; username: string };

export async function login(username: string, password: string): Promise<PendingLogin> {
  const name = username.trim().toLowerCase();
  return { ...(await new Api().json<Omit<PendingLogin, "username">>("POST", "/auth/login", { username: name, password })), username: name };
}

/** Second step of signing in: the recovery key certifies this device. */
export async function approveDevice(vault: Vault, pending: PendingLogin, recoveryKey: string) {
  const account = c.accountFromRecovery(recoveryKey);
  if (account.pub !== pending.accountKey) throw new Error("That recovery key doesn't belong to this account.");
  const device = c.createDevice(account, crypto.randomUUID());
  await new Api(pending.token).json("POST", "/auth/enrol", enrolment(device));
  await saveAccount(vault, pending.token, pending.userId, pending.username, pending.username, device);
}

export async function resetIdentity(vault: Vault, pending: PendingLogin, newRecoveryKey: string) {
  const account = c.accountFromRecovery(newRecoveryKey);
  const device = c.createDevice(account, crypto.randomUUID());
  await new Api(pending.token).json("POST", "/auth/reset-identity", { accountKey: account.pub, ...enrolment(device) });
  await saveAccount(vault, pending.token, pending.userId, pending.username, pending.username, device);
}

export async function recoverPassword(username: string, recoveryKey: string, password: string) {
  const account = c.accountFromRecovery(recoveryKey);
  const name = username.trim().toLowerCase();
  const api = new Api();
  const { nonce } = await api.json<{ nonce: string }>("POST", "/auth/recover/start", { username: name });
  await api.json("POST", "/auth/recover/finish", { username: name, nonce, signature: c.signRecovery(account, name, nonce), password });
}

export const appeal = (username: string, password: string, reason: string) =>
  new Api().json("POST", "/auth/appeal", { username: username.trim().toLowerCase(), password, reason });
