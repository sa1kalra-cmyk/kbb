// DOM glue for callback.html. The decisions live in callback-core.js.
import { describeLocalResult, planCallback } from "./callback-core.js";

/** Set by basket.html when it sends a basket to Kite (same site, so the same storage). */
const BASKET_AT_KEY = "kbb:basket-at";

function basketSentAt() {
  try {
    const at = Number(window.localStorage.getItem(BASKET_AT_KEY));
    return Number.isFinite(at) && at > 0 ? at : undefined;
  } catch {
    return undefined;
  }
}

const LOCAL_TIMEOUT_MS = 4000;

/** @param {string} id */
function el(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node;
}

/**
 * @param {string} text
 * @param {"working" | "ok" | "error" | "info"} tone
 */
function setStatus(text, tone) {
  const status = el("status");
  status.textContent = text;
  status.dataset.tone = tone;
}

/** @param {import("./callback-core.js").HandoffPlan} plan @param {boolean} emphasise */
function showTelegramOptions(plan, emphasise) {
  if (plan.telegramUrl) {
    const link = /** @type {HTMLAnchorElement} */ (el("telegram-link"));
    link.href = plan.telegramUrl;
    link.classList.toggle("primary", emphasise);
    el("telegram").hidden = false;
  }
  // The manual /token route only when the token can't travel in a t.me link (spec §6.3).
  if (!plan.telegramUrl) {
    el("manual-command").textContent = plan.manualCommand;
    el("manual-bot").textContent = plan.botUsername ? `@${plan.botUsername}` : "your bot";
    el("manual").hidden = false;
  }
}

async function copyManualCommand() {
  const button = /** @type {HTMLButtonElement} */ (el("copy"));
  try {
    await navigator.clipboard.writeText(el("manual-command").textContent ?? "");
    button.textContent = "Copied";
  } catch {
    button.textContent = "Copy failed. Select the text instead";
  }
}

async function main() {
  const plan = planCallback(window.location.search, basketSentAt());
  // Don't leave the one-time token in the address bar or history.
  window.history.replaceState(null, "", window.location.pathname);

  // Back from executing a basket (Q35): nothing to hand to the bot. Kite's return doesn't say
  // for sure whether the orders went in (Q39), so without a success it points to Kite's Orders tab.
  if (plan.kind === "basket") {
    el("title").textContent = "Kite basket";
    setStatus(
      plan.executed
        ? "✅ Done in Kite. Nothing to do here: you can close this tab. The bot reads today's orders after the market closes."
        : "Back from Kite. If you tapped Execute, your orders are in Kite's Orders tab and the bot reads them after the market closes. If you didn't, open the basket link from Telegram again.",
      plan.executed ? "ok" : "info",
    );
    const reply = el("kite-reply");
    reply.textContent = plan.reply;
    reply.hidden = false;
    try {
      window.localStorage.removeItem(BASKET_AT_KEY);
    } catch {
      // private mode: nothing was stored
    }
    return;
  }

  if (plan.kind === "error") {
    setStatus(plan.message, "error");
    return;
  }
  el("copy").addEventListener("click", copyManualCommand);

  if (!plan.localUrl) {
    setStatus("Hand the login to your bot:", "info");
    showTelegramOptions(plan, true);
    return;
  }

  setStatus("Connecting to the bot on this computer…", "working");
  try {
    const response = await fetch(plan.localUrl, {
      mode: "cors",
      cache: "no-store",
      signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS),
    });
    const result = describeLocalResult(await response.json());
    setStatus(result.text, result.ok ? "ok" : "error");
    // Keep the Telegram route available but secondary after a local success.
    showTelegramOptions(plan, !result.ok);
    if (result.ok) el("telegram-hint").textContent = "No Telegram message? Hand it over again:";
  } catch {
    // Not on the bot's PC (e.g. a phone), or the browser blocked the local request.
    setStatus("Hand the login to your bot:", "info");
    showTelegramOptions(plan, true);
  }
}

main();
