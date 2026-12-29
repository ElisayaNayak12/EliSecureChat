/**
 * Remembers every contact device this browser has seen, so the server can't quietly swap keys.
 *  - A known device whose keys differ is an attack or a serious fault: nothing is sent or trusted.
 *  - A new device is normal (new phone, reinstall). It shows a notice, and pauses sending if you had verified that person.
 */
import type { PublicDevice } from "./envelope";

export type PinnedDevice = { agreementKey: string; signingKey: string; kemKey?: string };
export type PinState = {
  devices: Record<string, Record<string, PinnedDevice>>; // userId -> deviceId -> keys
  /** People whose security code you compared, with the devices they had at that moment. */
  verified: Record<string, string[]>;
};

export class SwappedKeysError extends Error {
  constructor() {
    super("The server sent different encryption keys for a device you already know. Nothing was sent. Contact the person another way.");
  }
}

export const emptyPins = (): PinState => ({ devices: {}, verified: {} });

/** Checks directory devices against what was seen before, remembers new ones, and reports who has new devices. */
export function checkPins(state: PinState, devices: PublicDevice[]): { next: PinState; newDevicesOf: string[] } {
  const next: PinState = { devices: { ...state.devices }, verified: state.verified };
  const newDevicesOf = new Set<string>();
  for (const d of devices) {
    const known = next.devices[d.userId];
    const pin = known?.[d.deviceId];
    if (pin) {
      // A device from before post-quantum support may add its (self-signed) ML-KEM key once. Losing it is a downgrade.
      const sameKem = pin.kemKey === d.kemKey || pin.kemKey === undefined;
      if (pin.signingKey !== d.signingKey || pin.agreementKey !== d.agreementKey || !sameKem) throw new SwappedKeysError();
      if (pin.kemKey === d.kemKey) continue;
    } else if (known) {
      newDevicesOf.add(d.userId);
    }
    next.devices[d.userId] = {
      ...known,
      [d.deviceId]: { agreementKey: d.agreementKey, signingKey: d.signingKey, ...(d.kemKey ? { kemKey: d.kemKey } : {}) },
    };
  }
  return { next, newDevicesOf: [...newDevicesOf] };
}

/** True when you verified this person and they now have a device you haven't checked. */
export function needsReview(state: PinState, userId: string, activeDeviceIds: string[]): boolean {
  const checked = state.verified[userId];
  return !!checked && activeDeviceIds.some((id) => !checked.includes(id));
}
