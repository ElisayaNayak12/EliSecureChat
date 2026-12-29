# EliSecureChat

A private messenger. Messages, files and calls are encrypted on your device, and the server only ever holds ciphertext, which it deletes once it's delivered. No phone number needed.

> **Not audited yet.** The design follows Signal's published specifications, but no outside cryptographer has reviewed this code. Don't rely on it where someone's safety is at stake until that has happened. See [docs/SECURITY.md](docs/SECURITY.md).

## Run it

Needs Node.js 22.13 or newer.

```bash
npm install
npm run dev
```

| | |
|---|---|
| Chat app | http://localhost:5173 |
| Admin | http://localhost:5174 (the login is printed in the terminal) |

To try it alone, open the chat app in a normal window and a private window, create two accounts, and message one from the other by username.

**Production:** `npm run build`, then `npm start`. One process serves the API and the chat app on port 3000. Put it behind HTTPS: browsers refuse to do encryption on plain `http://` addresses other than localhost. Settings are in [`apps/backend/.env.example`](apps/backend/.env.example).

**Calls across different networks** need a STUN/TURN server. Set it when building the web app:

```bash
VITE_ICE_SERVERS='[{"urls":"turn:turn.example.com","username":"u","credential":"p"}]' npm run web:build
```

Without one, calls work on the same computer or local network.

## Test it

```bash
npm test           # cryptography and server rules
npm run test:e2e   # real browsers: chat, files, voice, video, groups, second device, passcode
```

## What's in it

- One-to-one and group chats (up to 64 people), replies, reactions, edits, pins, search, drafts, archive
- Photos (location data removed), files up to 50 MB, voice messages, voice and video calls
- Disappearing messages, and erasing a chat for both people when both agree
- Message requests: strangers can't tell whether you've read them until you accept
- Up to 6 devices per account, each approved with your recovery key
- Security numbers to compare, a chat pattern drawn from them, and a warning if anyone's key changes
- Passcode lock that encrypts everything stored on the device
- Light and dark themes, phone and desktop layouts, installable from the browser

## Where things are

| Path | What it does |
|---|---|
| `packages/crypto` | All cryptography, with its tests |
| `apps/backend` | NestJS and SQLite: accounts, public keys, encrypted relay |
| `apps/web` | React app. `src/lib/engine.ts` owns keys and messages |
| `apps/admin` | Accounts, suspensions and review requests. It can't show messages |
| `apps/mobile` | Old React Native sketch from v1. **It doesn't work with this server** |
| `docs` | [Security design](docs/SECURITY.md), [competitor research and roadmap](docs/PRODUCT.md) |
