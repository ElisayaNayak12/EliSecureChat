// Drives real browsers against the production build. Run: npm run test:e2e
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const PORT = 3377;
const BASE = `http://localhost:${PORT}`;
const root = resolve(import.meta.dirname, "..");
const dataDir = mkdtempSync(join(tmpdir(), "eli-e2e-"));
const shots = process.env.SHOTS ? resolve(process.env.SHOTS) : join(dataDir, "shots");
mkdirSync(shots, { recursive: true });

const server = spawn(process.execPath, ["apps/backend/dist/main.js"], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), DATA_DIR: join(dataDir, "db"), NODE_ENV: "test", RATE_LIMIT: "off", ADMIN_PASSWORD: "e2e-admin-password" },
  stdio: ["ignore", "ignore", "inherit"],
});
for (let i = 0; ; i++) {
  if (await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)) break;
  assert.ok(i < 60, "server didn't start");
  await new Promise((r) => setTimeout(r, 250));
}

const launch = { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] };
const browser = await chromium
  .launch({ channel: "chrome", ...launch })
  .catch(() => chromium.launch({ channel: "msedge", ...launch }))
  .catch(() => chromium.launch(launch));
const problems = [];
let cameraDropouts = 0;

async function open(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 }, colorScheme: "light", permissions: ["clipboard-read", "clipboard-write", "microphone", "camera"], ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("console", (m) => {
    if (/Couldn't open the .*NotFoundError/.test(m.text())) cameraDropouts++;
    if (/Content Security Policy|Couldn't (decrypt|apply)/.test(m.text())) problems.push(m.text().slice(0, 300));
  });
  await page.goto(BASE);
  return page;
}
const PASSWORD = "correct horse battery";
async function signUp(page, name, username) {
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  const key = (await page.locator(".recovery-key span").allTextContents()).join("-");
  if (username === "asha_k") await shot(page, "recovery-key");
  await page.getByLabel(/Type the last 4/).fill(key.slice(-4));
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("button", { name: "New chat" }).first().waitFor();
  return key;
}
const shot = (page, name) => page.screenshot({ path: join(shots, `${name}.png`) });
const say = async (page, text) => {
  await page.getByRole("textbox", { name: "Message" }).fill(text);
  await page.getByRole("textbox", { name: "Message" }).press("Enter");
};
const bubble = (page, text) => page.locator(".bubble").filter({ has: page.locator("p", { hasText: text }) });
const options = async (page, text, action) => {
  await bubble(page, text).last().click({ button: "right" });
  await page.getByRole("menuitem", { name: action, exact: true }).click();
};
const step = async (name, work) => {
  const start = Date.now();
  await work();
  console.log(`  ok  ${name} (${Date.now() - start} ms)`);
};

let failed = false;
let current = [];
try {
  const asha = await open();
  const ben = await open();
  const mira = await open({ viewport: { width: 390, height: 844 }, colorScheme: "dark", hasTouch: true, isMobile: true });
  current = [asha, ben, mira];
  let ashaKey;

  await step("three people create accounts", async () => {
    await shot(asha, "welcome");
    await shot(mira, "welcome-phone");
    ashaKey = await signUp(asha, "Asha Kapoor", "asha_k");
    await shot(asha, "empty");
    await signUp(ben, "Ben Okafor", "ben_o");
    await signUp(mira, "Mira Sol", "mira");
  });

  await step("start a chat; it arrives as a request; accept it", async () => {
    await asha.getByRole("button", { name: "New chat" }).first().click();
    await asha.getByLabel("Username").fill("ben_o");
    await shot(asha, "new-chat");
    await asha.getByRole("button", { name: "Open chat" }).click();
    await say(asha, "Hey Ben, are we still on for Saturday?");
    await ben.locator(".chat-row", { hasText: "Asha Kapoor" }).click();
    await bubble(ben, "still on for Saturday").waitFor();
    await shot(ben, "request");
    assert.equal(await asha.locator(".mine .receipt.read").count(), 0, "a request must not send read receipts");
    await ben.getByRole("button", { name: "Accept" }).click();
    await asha.locator(".mine .receipt.read").first().waitFor();
  });

  await step("typing, replies, reactions, edits, deletes, pins", async () => {
    await ben.getByRole("textbox", { name: "Message" }).pressSequentially("Yes");
    await asha.locator(".typing-dots").waitFor();
    await say(ben, "Yes! The 10:40 train gets us there before lunch.");
    await options(asha, "10:40 train", "Reply");
    await say(asha, "Perfect. I'll book two seats.");
    await bubble(ben, "book two seats").locator(".quote").waitFor();
    await bubble(asha, "10:40 train").click({ button: "right" });
    await asha.getByRole("button", { name: "React with ❤️" }).click();
    await ben.locator(".reactions", { hasText: "❤️" }).waitFor();
    await options(asha, "book two seats", "Edit");
    await say(asha, "Perfect. I'll book two window seats.");
    await bubble(ben, "two window seats").getByText("Edited").waitFor();
    await say(ben, "oops wrong chat");
    await options(ben, "oops wrong chat", "Delete for everyone");
    await ben.getByRole("button", { name: "Delete for everyone" }).click();
    await bubble(asha, "Message deleted").waitFor();
    await options(ben, "10:40 train", "Pin");
    await asha.locator(".pinned", { hasText: "10:40 train" }).waitFor();
  });

  await step("photo and file arrive decrypted; the server holds only ciphertext", async () => {
    const png = await asha.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 900;
      c.height = 600;
      const x = c.getContext("2d");
      const sky = x.createLinearGradient(0, 0, 0, 600);
      sky.addColorStop(0, "#f7a35c");
      sky.addColorStop(0.6, "#7a4d8f");
      sky.addColorStop(1, "#1c2350");
      x.fillStyle = sky;
      x.fillRect(0, 0, 900, 600);
      x.fillStyle = "#131a3c";
      x.beginPath();
      x.moveTo(0, 600);
      for (let i = 0; i <= 900; i += 60) x.lineTo(i, 430 - Math.abs(Math.sin(i / 130)) * 150);
      x.lineTo(900, 600);
      x.fill();
      return c.toDataURL("image/png").split(",")[1];
    });
    const file = join(dataDir, "ridge.png");
    writeFileSync(file, Buffer.from(png, "base64"));
    await asha.locator('input[type="file"]').setInputFiles(file);
    await ben.locator(".picture img").waitFor();
    assert.ok(await ben.locator(".picture img").evaluate((i) => i.decode().then(() => i.naturalWidth === 900)));
    const note = join(dataDir, "tickets.txt");
    writeFileSync(note, "PLAINTEXT-MARKER tickets");
    await ben.locator('input[type="file"]').setInputFiles(note);
    await asha.locator(".attachment", { hasText: "tickets.txt" }).waitFor();
    const [download] = await Promise.all([asha.waitForEvent("download"), asha.locator(".attachment").click()]);
    assert.equal(readFileSync(await download.path(), "utf8"), "PLAINTEXT-MARKER tickets");
    const onDisk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? onDisk(join(dir, e.name)) : e.name.endsWith("-shm") ? [] : [readFileSync(join(dir, e.name), "latin1")]));
    const everything = onDisk(join(dataDir, "db")).join("");
    for (const secret of ["PLAINTEXT-MARKER", "10:40 train", "tickets.txt", "window seats", PASSWORD]) assert.ok(!everything.includes(secret), `server disk contains "${secret}"`);
  });

  await step("voice message", async () => {
    await ben.getByRole("button", { name: "Record a voice message" }).click();
    await ben.waitForTimeout(1600);
    await ben.getByRole("button", { name: "Send voice message" }).click();
    await asha.locator(".voice").waitFor();
    await asha.getByRole("button", { name: "Play voice message" }).click();
    await asha.getByRole("button", { name: "Pause voice message" }).waitFor();
  });

  await step("both sides see the same security number and pattern", async () => {
    for (const p of [asha, ben]) await p.getByRole("button", { name: "Chat details" }).click();
    const read = async (p) => {
      await p.locator(".safety output span").first().waitFor();
      return [(await p.locator(".safety output span").allTextContents()).join(""), await p.locator(".messages").evaluate((e) => e.style.backgroundImage)];
    };
    const [a, b] = [await read(asha), await read(ben)];
    assert.match(a[0], /^\d{60}$/);
    assert.deepEqual(a, b);
    await asha.getByRole("button", { name: "They match" }).click();
    await asha.locator(".conversation-top .verified").waitFor();
    await shot(asha, "chat-light");
    await asha.emulateMedia({ colorScheme: "dark" });
    await shot(asha, "chat-dark");
    await asha.emulateMedia({ colorScheme: "light" });
    for (const p of [asha, ben]) await p.getByRole("button", { name: "Close details" }).click();
  });

  await step("video call connects with real media both ways", async () => {
    // Chrome's simulated camera sometimes disappears for a moment ("Requested device not found"). The app then
    // correctly continues as a voice call, so redial when, and only when, that happened.
    for (let attempt = 1; ; attempt++) {
      const dropouts = cameraDropouts;
      await asha.getByRole("button", { name: "Video call" }).click();
      await ben.getByRole("button", { name: "Answer" }).waitFor();
      if (attempt === 1) await shot(ben, "call-incoming");
      await ben.getByRole("button", { name: "Answer" }).click();
      try {
        for (const p of [asha, ben]) {
          await p.waitForFunction(() => document.querySelector("video.remote")?.videoWidth > 0 && document.querySelector("video.remote").currentTime > 0.5);
        }
        break;
      } catch (err) {
        if (cameraDropouts === dropouts || attempt === 3) throw err;
        await asha.getByRole("button", { name: "Hang up" }).click();
        for (const p of [asha, ben]) await p.locator(".call").waitFor({ state: "detached" });
      }
    }
    await shot(asha, "call-active");
    await asha.getByRole("button", { name: "Hang up" }).click();
    await ben.locator(".call").waitFor({ state: "detached" });
    await asha.locator(".call").waitFor({ state: "detached" });
  });

  await step("group chat on a phone", async () => {
    await asha.getByRole("button", { name: "New chat" }).first().click();
    await asha.getByRole("button", { name: "Group", exact: true }).click();
    await asha.getByLabel("Group name").fill("Hill trip");
    await asha.locator(".pick button", { hasText: "Ben Okafor" }).click();
    await asha.getByLabel("Username").fill("mira");
    await asha.getByRole("button", { name: "Add", exact: true }).click();
    await asha.locator(".chips", { hasText: "Mira" }).waitFor();
    await asha.getByRole("button", { name: "Create group" }).click();
    await asha.locator(".conversation-top", { hasText: "Hill trip" }).waitFor();
    await say(asha, "Trip plan lives here now. Who's bringing the stove?");
    await mira.locator(".chat-row", { hasText: "Hill trip" }).tap();
    await mira.getByRole("button", { name: "Accept" }).tap();
    await mira.getByRole("textbox", { name: "Message" }).fill("Me! And the good coffee ☕");
    await mira.getByRole("button", { name: "Send", exact: true }).tap();
    await bubble(asha, "good coffee").waitFor();
    await ben.locator(".chat-row", { hasText: "Hill trip" }).click();
    await ben.getByRole("button", { name: "Accept" }).click();
    await say(ben, "Then I'll carry the tent.");
    await bubble(mira, "carry the tent").waitFor();
    await shot(mira, "group-phone");
    await mira.getByRole("button", { name: "Back to chats" }).tap();
    await shot(mira, "list-phone");
  });

  await step("messages sent while the app is closed arrive when it opens", async () => {
    await asha.locator(".chat-row", { hasText: "Ben Okafor" }).click();
    await ben.goto("about:blank");
    await say(asha, "sent while you were away 1");
    await say(asha, "sent while you were away 2");
    await asha.locator(".line.mine", { hasText: "away 2" }).getByLabel("Sent").waitFor();
    await ben.goto(BASE);
    await ben.locator(".chat-row", { hasText: "Asha Kapoor" }).click();
    await bubble(ben, "away 2").waitFor({ timeout: 25_000 });
    await bubble(ben, "away 1").waitFor();
  });

  await step("history survives a reload; a second tab is held back", async () => {
    await ben.reload();
    await ben.locator(".chat-row", { hasText: "Asha Kapoor" }).click();
    await bubble(ben, "10:40 train").waitFor();
    // Ben reloaded the instant he'd read these; the receipts must still go out.
    await asha.locator(".line.mine", { hasText: "away 2" }).getByLabel("Read").waitFor();
    const second = await ben.context().newPage();
    await second.goto(BASE);
    await second.getByText("open in another tab").waitFor();
    await second.close();
  });

  await step("search finds messages on the device", async () => {
    await asha.getByLabel("Search chats and messages").fill("window seats");
    await asha.locator(".chat-row.hit").click();
    await asha.locator(".focused", { hasText: "window seats" }).waitFor();
    await asha.getByRole("button", { name: "Clear search" }).click();
  });

  await step("disappearing messages disappear on both sides", async () => {
    await asha.getByRole("button", { name: "Chat details" }).click();
    await asha.getByLabel("Disappearing messages").selectOption("30");
    await ben.locator(".notice", { hasText: "Asha Kapoor set messages to disappear" }).waitFor();
    await asha.getByRole("button", { name: "Close details" }).click();
    await say(asha, "gate code 7731");
    await bubble(ben, "gate code").waitFor();
    await Promise.all([asha, ben].map((p) => bubble(p, "gate code").waitFor({ state: "detached", timeout: 40_000 })));
  });

  const laptop = await open();
  current.push(laptop);
  await step("a second device needs the recovery key, then receives new messages", async () => {
    await laptop.getByRole("button", { name: "Sign in" }).click();
    await laptop.getByLabel("Username").fill("asha_k");
    await laptop.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await laptop.getByRole("button", { name: "Continue" }).click();
    await laptop.getByLabel("Recovery key").fill("AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA");
    await laptop.getByRole("button", { name: "Approve device" }).click();
    await laptop.getByText("doesn't belong to this account").waitFor();
    await laptop.getByLabel("Recovery key").fill(ashaKey.toLowerCase());
    await laptop.getByRole("button", { name: "Approve device" }).click();
    await laptop.getByRole("button", { name: "New chat" }).first().waitFor();
    // The old device briefs the new one: no message requests, group names known, Ben still verified.
    await laptop.locator(".chat-row", { hasText: "Hill trip" }).waitFor();
    assert.equal(await laptop.getByText("Message requests").count(), 0);
    await say(ben, "hello to both your devices");
    await bubble(asha, "both your devices").waitFor();
    await laptop.locator(".chat-row", { hasText: "Ben Okafor" }).click();
    await laptop.locator(".conversation-top .verified").waitFor();
    await bubble(laptop, "both your devices").waitFor();
    await say(laptop, "typed on the laptop");
    await bubble(ben, "typed on the laptop").waitFor();
    await bubble(asha, "typed on the laptop").waitFor();
  });

  await step("passcode locks the device", async () => {
    await asha.getByRole("button", { name: "Settings and profile" }).click();
    await shot(asha, "settings");
    await asha.getByRole("button", { name: "Set up" }).click();
    await asha.getByLabel("New passcode").fill("246810");
    await asha.getByLabel("Repeat it").fill("246810");
    await asha.getByRole("button", { name: "Save passcode" }).click();
    await asha.getByRole("button", { name: "Lock now" }).click();
    await asha.getByRole("heading", { name: "Unlock EliSecureChat" }).waitFor();
    await asha.getByLabel("Passcode", { exact: true }).fill("000000");
    await asha.getByRole("button", { name: "Unlock" }).click();
    await asha.getByText("isn't right").waitFor();
    await asha.getByLabel("Passcode", { exact: true }).fill("246810");
    await asha.getByRole("button", { name: "Unlock" }).click();
    await asha.locator(".chat-row", { hasText: "Ben Okafor" }).click();
    await bubble(asha, "typed on the laptop").waitFor();
  });

  await step("mutual erase", async () => {
    await ben.getByRole("button", { name: "Chat details" }).click();
    await ben.getByRole("button", { name: "Erase for both of us" }).click();
    await ben.getByRole("button", { name: "Send request" }).click();
    await asha.getByRole("button", { name: "Erase for both" }).click();
    for (const p of [asha, ben]) {
      await p.locator(".notice", { hasText: "erased for both of you" }).waitFor();
      assert.equal(await p.locator(".bubble").count(), 0);
    }
    await ben.getByRole("button", { name: "Close details" }).click();
  });

  await step("losing the recovery key resets identity, and contacts are warned", async () => {
    const fresh = await open();
    current.push(fresh);
    await fresh.getByRole("button", { name: "Sign in" }).click();
    await fresh.getByLabel("Username").fill("asha_k");
    await fresh.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await fresh.getByRole("button", { name: "Continue" }).click();
    await fresh.getByRole("button", { name: "I lost my recovery key" }).click();
    const key = (await fresh.locator(".recovery-key span").allTextContents()).join("-");
    await fresh.getByLabel(/Type the last 4/).fill(key.slice(-4));
    await fresh.getByRole("button", { name: "Replace my key" }).click();
    await fresh.getByRole("button", { name: "New chat" }).first().waitFor();
    await asha.getByText("This device was signed out").waitFor();
    await laptop.getByText("This device was signed out").waitFor();
    await say(ben, "is this still you?");
    await ben.getByText("security key changed.").waitFor();
    await shot(ben, "key-changed");
    await ben.getByRole("button", { name: "Continue anyway" }).click();
    await ben.getByRole("button", { name: "Not sent. Try again" }).click();
    await fresh.locator(".chat-row", { hasText: "Ben Okafor" }).click();
    await bubble(fresh, "is this still you?").waitFor();
  });

  assert.deepEqual(problems, []);
  console.log(`\nAll browser checks passed. Screenshots: ${shots}`);
} catch (err) {
  failed = true;
  console.error("\nFAILED:", err.message, "\n", problems.join("\n"));
  for (const [i, p] of current.entries()) await shot(p, `failure-${i}`).catch(() => {});
  console.error(`Screenshots: ${shots}`);
} finally {
  await browser.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
