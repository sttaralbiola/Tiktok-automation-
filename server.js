import express from "express";
import { chromium } from "playwright";

const app = express();
const PORT = process.env.PORT || 3000;
const TRIGGER_KEY = process.env.TRIGGER_KEY;
const FIFTEEN_HOURS_MS = 15 * 60 * 60 * 1000;

const RAW_COOKIES = process.env.TIKTOK_COOKIES_JSON || "[]";
const FRIENDS = (process.env.TIKTOK_FRIENDS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const MESSAGE = process.env.STREAK_MESSAGE || "streak 🔥";

let lastSentAt = 0;
let lastStatus = "idle";
let lastError = null;
let isRunning = false;

function normalizeCookiesForPlaywright(rawCookies) {
  const sameSiteMap = {
    strict: "Strict",
    lax: "Lax",
    none: "None",
    no_restriction: "None",
    unspecified: "Lax",
  };

  return rawCookies
    .filter((c) => c.name && c.value && c.domain)
    .map((c) => {
      const cookie = {
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path || "/",
        httpOnly: Boolean(c.httpOnly),
        secure: Boolean(c.secure),
        sameSite: sameSiteMap[(c.sameSite || "").toLowerCase()] || "Lax",
      };

      if (c.expirationDate) {
        cookie.expires = Math.floor(Number(c.expirationDate));
      }

      if (cookie.sameSite === "None") {
        cookie.secure = true;
      }

      return cookie;
    });
}

async function sendStreakMessages() {
  const parsed = JSON.parse(RAW_COOKIES);
  const cookies = normalizeCookiesForPlaywright(parsed);
  if (!cookies.length) throw new Error("Missing TIKTOK_COOKIES_JSON");
  if (!FRIENDS.length) throw new Error("Missing TIKTOK_FRIENDS");

  const browser = await chromium.launch({
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--single-process",
    ],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    });

    await context.addCookies(cookies);
    const page = await context.newPage();

    await page.goto("https://www.tiktok.com/messages", {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    await page.waitForTimeout(5000);

    if (page.url().includes("/login")) {
      throw new Error("Expired ang TikTok cookies. I-update ang TIKTOK_COOKIES_JSON.");
    }

    for (const friend of FRIENDS) {
      const chatItem = page.getByText(friend, { exact: false }).first();
      await chatItem.click({ timeout: 20000 });

      const messageBox = page.locator('[contenteditable="true"]').first();
      await messageBox.click({ timeout: 15000 });
      await page.keyboard.type(MESSAGE, { delay: 80 });
      await page.keyboard.press("Enter");

      const delay = 10000 + Math.floor(Math.random() * 15000);
      await page.waitForTimeout(delay);
    }
  } finally {
    await browser.close();
  }
}

app.get("/health", (req, res) => {
  const mem = process.memoryUsage();
  const nextInMs = lastSentAt
    ? Math.max(0, FIFTEEN_HOURS_MS - (Date.now() - lastSentAt))
    : 0;

  res.status(200).json({
    ok: true,
    status: isRunning ? "running" : lastStatus,
    uptimeSeconds: Math.floor(process.uptime()),
    memoryMB: {
      rss: Math.round(mem.rss / 1024 / 1024),
      heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
    },
    lastSentAt: lastSentAt ? new Date(lastSentAt).toISOString() : null,
    nextInMinutes: Math.ceil(nextInMs / 60000),
    lastError,
  });
});

app.get("/check", async (req, res) => {
  if (!TRIGGER_KEY || req.query.key !== TRIGGER_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (isRunning) {
    return res.json({ status: "busy" });
  }

  const now = Date.now();
  if (lastSentAt && now - lastSentAt < FIFTEEN_HOURS_MS) {
    const nextInMinutes = Math.ceil(
      (FIFTEEN_HOURS_MS - (now - lastSentAt)) / 60000
    );
    return res.json({ status: "waiting", nextInMinutes });
  }

  isRunning = true;
  lastStatus = "running";
  lastError = null;
  res.json({ status: "triggered" });

  try {
    await sendStreakMessages();
    lastSentAt = Date.now();
    lastStatus = "success";
  } catch (err) {
    lastStatus = "error";
    lastError = err.message;
    console.error("Streak send failed:", err.message);
  } finally {
    isRunning = false;
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
