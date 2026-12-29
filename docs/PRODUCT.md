# Product research and direction

December 2026.

## The short version

"More secure than every other app" isn't a claim we can make today, and security people would take it apart. Signal has years of outside review and we have none. There is a claim we can defend:

> **Everything is private by default, with no phone number, and you can see that it's working.**

Telegram doesn't encrypt normal chats end to end. WhatsApp and Signal do, but they start from a phone number, and their key checks sit on a screen few people open. EliSecureChat draws each chat's background from its security number, so the check is always in view.

## Comparison

| | EliSecureChat v2 | Telegram | WhatsApp | Signal |
|---|---|---|---|---|
| Normal chats end-to-end encrypted | Yes | **No**, only Secret Chats [1] | Yes | Yes |
| Groups end-to-end encrypted | Yes | **No** [1] | Yes | Yes |
| Post-quantum protection | Handshake, all chats | None found | Rolling out to one-to-one chats, not finished [2] | Handshake, and the ratchet is rolling out [3] |
| Sign up without a phone number | **Yes** | No † | No † | No † |
| New device needs a secret the server lacks | **Yes** (recovery key) | No † | Approved from the phone † | Approved from the phone † |
| History on a new device | **No** | Yes | Yes † | Partly † |
| Hides who talks to whom from the server | No | No | No | Partly † |
| Independent audits | **None yet** | Some † | Some † | Many † |
| Native phone apps | **Not yet** | Yes | Yes | Yes |
| Large groups and channels | **No** (64 people) | Best in class † | Yes † | Up to about 1,000 † |

† From general knowledge, not confirmed against a source for this document. Check before using it in public.

Sources:

1. [Telegram FAQ](https://telegram.org/faq), read through search results because the page itself couldn't be loaded from this network
2. [The Hacker News, 23 December 2026](https://thehackernews.com/2026/12/whatsapp-begins-rolling-out-hybrid-post.html): one-to-one chats first, more in the first half of 2027
3. [Signal, "Signal Protocol and Post-Quantum Ratchets", October 2025](https://signal.org/blog/spqr/)

## Who it's for first

People who need a private line and don't want to hand over a phone number: small teams handling client information, clinics, lawyers, journalists and their sources, families. They value groups under 64 people, files and calls. They don't need channels with a million subscribers, and competing with Telegram on that would mean giving up encryption.

## Design

The idea is the **security envelope**, whose inside is printed with a dense pattern so nobody can read the letter through the paper.

- **The pattern does a job.** It's generated from the chat's security number. Both people see the same one, and it changes if a key changes.
- **Marigold on navy** is easy to tell from Telegram's blue and WhatsApp's green.
- **Warnings are rare and specific.** The interface stays quiet until a key changes, then says what happened and what to do.

## Roadmap

| Order | Work | Why now |
|---|---|---|
| 1 | Outside security audit of `packages/crypto` and `engine.ts` | Every public security claim depends on it |
| 2 | Encrypted backup, and history transfer to a new device | The most likely reason people would leave |
| 3 | Signed Android, iOS and desktop apps with push notifications | Closes the biggest technical gap, and phones need push |
| 4 | TURN relay, with an option to always hide your IP address | Calls between different networks need it |
| 5 | Hide the sender from the server; post-quantum ratchet | Catches up with Signal on metadata |
| 6 | Group calls, then on-device translation and summaries | AI only if it runs on the device. Sending messages to an AI service would break the promise |

Before growing past one server, move from SQLite to PostgreSQL and share socket events through Redis.
