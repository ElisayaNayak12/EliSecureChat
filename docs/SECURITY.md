# Security design

## What was wrong in version 1

Each of these was reproduced against the old server before the rewrite. `apps/backend/test/server.test.ts` checks that they stay closed.

| Problem | Effect |
|---|---|
| No endpoint checked who was calling | Anyone could list every chat and read every message |
| `dev-login` | Sign in as anyone by phone number, without a password |
| `reset-password` asked only for name and phone | Take over any account |
| Base64 labelled "AES-256 End-to-End Encrypted" | Messages were readable by the server and the admin |
| Path traversal in file download | Read files outside the uploads folder |
| Default admin login `admin` / `admin123` | Full admin access |
| "AI verification" scores came from `Math.random()` | Identity checks meant nothing |
| Calls were a local camera preview and an animation | No call took place |

## How it works now

**Account key.** Signing up creates a 160-bit recovery key on your device. An Ed25519 account key is derived from it and used to certify that device. The recovery key is not stored and never sent. Adding a device needs both the password and the recovery key, so neither the server nor someone with your password can quietly add one.

**Sessions between devices.** The handshake follows Signal's PQXDH: X25519 plus ML-KEM-768, so recorded traffic stays closed unless both are broken. After that the Double Ratchet gives every message its own key. Stealing today's keys doesn't open earlier messages, and a session heals after a round trip.

**Messages.** The body is padded, then encrypted once with XChaCha20-Poly1305. The body's key and hash go to each recipient device through its own session. Edits, reactions, receipts, group names, timers and call setup all travel the same way.

**Files** are encrypted before upload with a one-off key carried inside the message.

**Calls** use WebRTC. The offer and answer, including the DTLS fingerprints, are sent as encrypted messages, so the server can't join the call.

**On your device,** everything is stored under AES-256-GCM. With a passcode set, the storage key is itself encrypted using PBKDF2 (600,000 rounds).

**Primitives** come from the `@noble` libraries, Node's crypto module and WebCrypto.

## What the server can and can't see

| Can see | Can't see |
|---|---|
| Username, display name, photo, "about" line | Message text, files, file names, reactions, receipts |
| Who shares a chat with whom, and group membership | Group names |
| When you're connected, IP addresses, message times and approximate sizes | Call audio and video, recovery keys |

It keeps a message until every device has received it, or 30 days at most. Files are kept for 30 days. Passwords are stored as scrypt hashes and login tokens as SHA-256 hashes.

## Known limits

Listed most important first.

1. **No independent audit.** This is the main gap between this app and Signal.
2. **It's a web app.** Whoever controls the server could send someone altered code that leaks their keys. A strict content security policy blocks injected scripts, but not this. Signed desktop and mobile apps are the fix.
3. **The server knows who talks to whom.** Signal's sealed sender hides more of this.
4. **Post-quantum protection covers the handshake only,** not the ongoing ratchet. Signal has begun adding that (SPQR).
5. **Without a passcode,** anyone who can read the browser profile can read the messages.
6. **Trust starts at first contact.** Compare security numbers to rule out a swapped key from the start.
7. **Groups warn but don't pause.** When a member's key changes, a one-to-one chat stops sending until you review it. A group only shows a notice.
8. **No backup.** If you lose your only device, its history is gone. The recovery key restores the account, not the messages.
9. **Calls connect directly,** so the other person can learn your IP address. A relay-only option is on the roadmap.
10. **Nothing stops a recipient** from taking a screenshot or a photo. Version 1's screenshot "detection" was removed: it couldn't detect most screenshots, and pressing Ctrl+P erased the chat.
