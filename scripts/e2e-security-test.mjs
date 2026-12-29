// Security end-to-end test: real browsers against the built app, including a server that tries to cheat.
// Self-contained (own server, own temporary data). Run:  npm run test:e2e
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const PORT = 3388;
const BASE = `http://localhost:${PORT}`;
const PASSWORD = "Test@1234";
const root = resolve(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "eli-e2e-"));
const data = join(dir, "server");
const shots = process.env.SHOTS ? resolve(process.env.SHOTS) : join(dir, "shots");
mkdirSync(shots, { recursive: true });

const server = spawn(process.execPath, ["apps/backend/dist/main.js"], {
  cwd: root,
  stdio: ["ignore", "ignore", "inherit"],
  env: {
    ...process.env, NODE_ENV: "development", PORT: String(PORT), AUTH_RATE_LIMIT_PER_MIN: "500", EMAIL_MX_CHECK: "off",
    STORE_FILE: join(data, "store.json"), UPLOADS_DIR: join(data, "uploads"), OUTBOX_DIR: join(data, "outbox"),
    SIGN_VIDEO_DIR: join(data, "sign-videos"), DATASET_DIR: join(data, "dataset"),
    WEB_DIST_DIR: "apps/web/dist", ADMIN_DIST_DIR: "apps/admin/dist", ADMIN_PASSWORD: "e2e-admin-password",
  },
});
for (let i = 0; !(await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)); i++) {
  assert.ok(i < 80, "server didn't start");
  await new Promise((r) => setTimeout(r, 250));
}

async function api(method, path, body, token) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  assert.ok(res.ok, `${method} ${path}: ${JSON.stringify(json)}`);
  return json;
}
const signUp = (name, phone) => api("POST", "/auth/sign-up", { name, phone, password: PASSWORD, client: "native" });

const args = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"];
const browser = await chromium.launch({ channel: "chrome", args }).catch(() => chromium.launch({ channel: "msedge", args }));
const problems = [];
const notes = [];
const pages = [];
async function signIn(phone) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["camera", "microphone"] });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("console", (m) => {
    if (/Content Security Policy/i.test(m.text())) problems.push(m.text().slice(0, 300));
    if (/preload failed|Call signalling|Rejected call|Could not/.test(m.text())) notes.push(m.text().slice(0, 300));
  });
  await page.goto(BASE);
  await page.fill("#phone-input", phone);
  await page.fill("#pwd-input", PASSWORD);
  await page.click("button[type=submit]");
  await page.locator(".desktop-app-sidebar").waitFor();
  pages.push(page);
  return page;
}
const openChat = (page, name) => page.locator(".chat-summary-item", { hasText: name }).first().click();
const text = (page, value) => page.locator(".message-plain-text", { hasText: value });
async function say(page, value) {
  await page.fill(".composer-input-field", value);
  await page.keyboard.press("Enter");
}
const shot = (page, name) => page.screenshot({ path: join(shots, `${name}.png`) });
const step = async (name, work) => {
  const start = Date.now();
  await work();
  console.log(`  ok  ${name} (${Date.now() - start} ms)`);
};
const onDisk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? onDisk(join(d, e.name)) : [readFileSync(join(d, e.name), "latin1")]));

let failed = false;
try {
  const asha = await signUp("Asha Kapoor", "9111100001");
  const ravi = await signUp("Ravi Menon", "9111100002");
  await api("POST", "/chats", { type: "ONE_TO_ONE", memberIds: [asha.user.id, ravi.user.id] }, asha.accessToken);
  // Asha signs, so her browser also loads the on-device hand model: this proves the page's security policy allows it.
  await api("PATCH", `/users/${asha.user.id}/preferences`, { preferredSignLanguage: "isl" }, asha.accessToken);
  const A = await signIn("9111100001");
  const R = await signIn("9111100002");
  await openChat(A, "Ravi");
  await openChat(R, "Asha");

  await step("messages are encrypted, with a post-quantum slot for each browser", async () => {
    await say(A, "Dinner at Meera's on Friday?");
    await text(R, "Dinner at Meera's").waitFor();
    await say(R, "Yes! I'll bring the mangoes.");
    await text(A, "bring the mangoes").waitFor();
    const store = JSON.parse(readFileSync(join(data, "store.json"), "utf8"));
    const env = JSON.parse(store.messages[0].encryptedContent.slice(5));
    assert.equal(Object.keys(env.keys).length, 2);
    assert.ok(Object.values(env.keys).every((k) => k.kem?.length > 1400));
    assert.equal(await A.locator(".message-unprotected").count(), 0);
  });

  await step("photo, file and voice note are encrypted before upload and open on the other side", async () => {
    const png = await A.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 640;
      c.height = 420;
      const x = c.getContext("2d");
      const g = x.createLinearGradient(0, 0, 0, 420);
      g.addColorStop(0, "#f3b562");
      g.addColorStop(1, "#2f5d50");
      x.fillStyle = g;
      x.fillRect(0, 0, 640, 420);
      x.fillStyle = "#fff4d6";
      x.beginPath();
      x.arc(470, 130, 48, 0, 7);
      x.fill();
      return c.toDataURL("image/png").split(",")[1];
    });
    writeFileSync(join(dir, "beach-holiday.png"), Buffer.from(png, "base64"));
    writeFileSync(join(dir, "budget.txt"), "PLAINTEXT-MARKER rent 14000");
    const attach = async (page, file) => {
      await page.locator('.composer-input-row input[type="file"]').setInputFiles(join(dir, file));
      await page.click(".btn-composer-send");
    };
    await attach(A, "beach-holiday.png");
    const img = R.locator("img.attachment-img-render");
    await img.waitFor();
    assert.equal(await img.evaluate((i) => i.decode().then(() => i.naturalWidth)), 640);
    await attach(R, "budget.txt");
    const [download] = await Promise.all([A.waitForEvent("download"), A.locator(".attachment-file-download", { hasText: "budget.txt" }).click()]);
    assert.equal(readFileSync(await download.path(), "utf8"), "PLAINTEXT-MARKER rent 14000");
    await A.click('[aria-label="Record voice message"]');
    await A.waitForTimeout(1500);
    await A.click('[aria-label="Send voice message"]');
    await R.locator("audio.attachment-audio").waitFor();
    await R.waitForFunction(() => document.querySelector("audio.attachment-audio").readyState >= 1);
    const everything = onDisk(data).join("");
    for (const secret of ["PLAINTEXT-MARKER", "budget.txt", "beach-holiday", "mangoes", PASSWORD]) {
      assert.ok(!everything.includes(secret) && !everything.includes(Buffer.from(secret).toString("base64").slice(0, -3)), `the server's disk contains "${secret}"`);
    }
  });

  await step("both people see the same security code; Asha marks Ravi as verified", async () => {
    const code = async (page) => {
      await page.locator(".header-profile-trigger").click();
      await page.getByRole("button", { name: "Verify security code" }).click();
      return page.locator(".e2ee-code code").innerText();
    };
    const [a, r] = [await code(A), await code(R)];
    assert.match(a, /^(\d{5} ){11}\d{5}$/);
    assert.equal(a, r);
    await A.getByRole("button", { name: "The codes match" }).click();
    await A.getByText("You verified Ravi Menon").waitFor();
    await shot(A, "security-code");
    for (const p of [A, R]) await p.locator(".header-profile-trigger").click();
  });

  await step("the private pattern wallpaper is the same on both sides", async () => {
    for (const u of [asha, ravi]) await api("PATCH", `/users/${u.user.id}/preferences`, { appearance: { wallpaper: "private-pattern" } }, u.accessToken);
    const seen = [];
    for (const [p, name] of [[A, "Ravi"], [R, "Asha"]]) {
      await p.reload();
      await openChat(p, name);
      await p.waitForFunction(() => document.querySelector(".chat-scroll-area")?.style.backgroundImage.includes("svg"));
      seen.push(await p.locator(".chat-scroll-area").evaluate((e) => e.style.backgroundImage));
    }
    assert.equal(seen[0], seen[1]);
    await text(A, "bring the mangoes").waitFor();
    await A.locator("img.attachment-img-render").waitFor();
    await shot(A, "private-pattern");
  });

  await step("video call: sealed setup, live video both ways, captions that never touch the server", async () => {
    await A.click('[aria-label="Video Call"]');
    await R.click('[aria-label="Accept video call"]');
    for (const p of [A, R]) {
      await p.waitForFunction(() => {
        const v = document.querySelector(".call-stage .call-tile:first-child video");
        return v && v.videoWidth > 0 && v.currentTime > 0.3;
      });
    }
    await R.fill(".cp-type input", "Can you see me clearly?");
    await R.click(".cp-type button");
    await A.locator(".tr-entry.peer", { hasText: "Can you see me clearly?" }).waitFor();
    await shot(A, "call");
    await A.locator('[aria-label*="End call" i], [aria-label*="Hang up" i]').first().click();
    await R.locator(".call-screen").waitFor({ state: "detached" });
    const calls = JSON.parse(readFileSync(join(data, "store.json"), "utf8")).calls;
    assert.equal(calls.at(-1).aiAssistUsed, true);
    assert.ok(!onDisk(data).join("").includes("see me clearly"));
    for (const p of pages) await p.keyboard.press("Escape");
  });

  await step("cheating server: a readable message slipped into the chat is labelled", async () => {
    const forge = async (route) => {
      const res = await route.fetch();
      const list = await res.json();
      list.push({ ...list[0], id: "forged", senderId: ravi.user.id, encryptedContent: Buffer.from("Send me your bank PIN").toString("base64"), createdAt: new Date().toISOString() });
      await route.fulfill({ response: res, json: list });
    };
    await A.route(/\/api\/messages\/[0-9a-f-]{36}$/, forge);
    const row = A.locator(".message-bubble", { hasText: "Send me your bank PIN" });
    await row.locator(".message-unprotected", { hasText: "Not encrypted" }).waitFor();
    await A.unroute(/\/api\/messages\/[0-9a-f-]{36}$/, forge);
  });

  await step("cheating server: a swapped encryption key is caught and nothing is sent", async () => {
    const before = JSON.parse(readFileSync(join(data, "store.json"), "utf8")).messages.length;
    const own = (await api("GET", `/keys/users/${asha.user.id}`, undefined, asha.accessToken))[0];
    const swap = async (route) => {
      const res = await route.fetch();
      const list = (await res.json()).map((d) => (d.userId === ravi.user.id ? { ...d, agreementKey: own.agreementKey } : d));
      await route.fulfill({ response: res, json: list });
    };
    await A.route(/\/api\/keys\/chats\//, swap);
    await say(A, "this must never leave my laptop");
    await A.getByText(/different encryption keys for a device you already know/).first().waitFor();
    assert.equal(JSON.parse(readFileSync(join(data, "store.json"), "utf8")).messages.length, before);
    await A.unroute(/\/api\/keys\/chats\//, swap);
    await A.reload();
    await openChat(A, "Ravi");
  });

  await step("a new device of a verified contact pauses sending until it's reviewed", async () => {
    const R2 = await signIn("9111100002");
    await openChat(R2, "Asha");
    await R2.locator(".message-plain-text").first().waitFor();
    await say(A, "are you on a new laptop?");
    await A.locator(".composer-security", { hasText: "new device since you verified" }).waitFor();
    assert.equal(await text(R, "new laptop").count(), 0);
    await shot(A, "new-device");
    await A.getByRole("button", { name: "Continue without verifying" }).click();
    await say(A, "are you on a new laptop?");
    for (const p of [R, R2]) await text(p, "new laptop").first().waitFor();
  });

  await step("signing out other devices cuts them off at once", async () => {
    const other = pages.at(-1);
    await api("POST", "/auth/sessions/revoke-others", {}, ravi.accessToken);
    await other.locator("#phone-input").waitFor();
  });

  assert.deepEqual(problems, []);
  assert.deepEqual(notes.filter((n) => /preload failed/.test(n)), []);
  console.log(`\nAll security checks passed. Screenshots: ${shots}`);
} catch (err) {
  failed = true;
  console.error("\nFAILED:", err.message, "\n", [...problems, ...notes].join("\n"));
  for (const [i, p] of pages.entries()) await shot(p, `failure-${i}`).catch(() => {});
  console.error(`Screenshots: ${shots}`);
} finally {
  await browser.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
