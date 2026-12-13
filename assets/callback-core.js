// Pure logic for callback.html (no DOM), so it can be unit-tested in Node.
//
// Kite redirects here after login with:
//   ?request_token=…&action=login&status=success   (from Kite)
//   &state=…&bot=…&port=…                           (our redirect_params, see app/src/kite/login.ts)
//
// Kite also comes back here after the owner executes a basket (Q35), with a request_token of
// its own but none of our redirect_params. That return is only acknowledged: its token is never
// shown or handed to the bot (the bot is already logged in for the day). Kite's docs don't say
// what else it sends back (after Finish, 2026-12: not status=success with a token, Q39), so the
// page never says the basket failed: it shows what came back (never the token) and points to
// Kite's Orders tab.
//
// The page then tries two hand-offs to the bot running on the owner's PC (spec §6.2/6.3):
//   1. local:    fetch http://127.0.0.1:<port>/kite/callback (works only on that PC)
//   2. telegram: t.me/<bot>?start=<request_token> (works anywhere Telegram is installed)
// The request_token is useless without the api_secret, which never leaves the PC.

const TOKEN_RE = /^[A-Za-z0-9]{8,128}$/;
/** Telegram deep-link start parameter: up to 64 of A–Z a–z 0–9 _ - */
const START_PARAM_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BOT_RE = /^[A-Za-z0-9_]{5,32}$/;
const STATE_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * @typedef {{ kind: "error", message: string }} ErrorPlan
 * @typedef {{
 *   kind: "handoff",
 *   requestToken: string,
 *   localUrl: string | undefined,
 *   telegramUrl: string | undefined,
 *   botUsername: string | undefined,
 *   manualCommand: string,
 * }} HandoffPlan
 * @typedef {{ kind: "basket", executed: boolean, reply: string }} BasketPlan
 * @typedef {ErrorPlan | HandoffPlan | BasketPlan} CallbackPlan
 */

/** A basket sent from this browser this recently makes a return that says "login" a basket one. */
export const BASKET_RECENT_MS = 30 * 60_000;

/**
 * A login carries our redirect_params (state, bot), or says action=login; a basket return
 * carries neither. basket.html notes when it sent a basket (`basketAt`), so a return that says
 * "login" but has none of our parameters right after a basket counts as the basket.
 * @param {URLSearchParams} params
 * @param {number | undefined} basketAt
 * @param {number} now
 */
function isLoginReturn(params, basketAt, now) {
  if (params.has("state") || params.has("bot")) return true;
  const recentBasket =
    basketAt !== undefined && now - basketAt >= 0 && now - basketAt < BASKET_RECENT_MS;
  return params.get("action") === "login" && !recentBasket;
}

/**
 * Decides what the callback page should do for a given query string.
 * @param {string} search  location.search, e.g. "?request_token=…&status=success"
 * @param {number} [basketAt]  when basket.html in this browser last sent a basket (ms)
 * @param {number} [now]
 * @returns {CallbackPlan}
 */
export function planCallback(search, basketAt = undefined, now = Date.now()) {
  const params = new URLSearchParams(search);
  const token = params.get("request_token") ?? "";
  if (!isLoginReturn(params, basketAt, now)) {
    const recentBasket =
      basketAt !== undefined && now - basketAt >= 0 && now - basketAt < BASKET_RECENT_MS;
    const basketMarked = [params.get("type"), params.get("action")].includes("basket");
    const success = params.get("status") === "success";
    // An Execute return (success with a token); or, for anything else, only with a sign of a
    // basket, so a cancelled login still reads as a login. Once it's a basket, success is enough.
    if ((success && token !== "") || recentBasket || basketMarked) {
      return { kind: "basket", executed: success, reply: describeKiteReply(params) };
    }
  }

  if (params.get("status") !== "success" || token === "") {
    return {
      kind: "error",
      message: "Kite didn't complete the login. Send /login to your bot in Telegram to try again.",
    };
  }
  if (!TOKEN_RE.test(token)) {
    return {
      kind: "error",
      message: "Kite sent an unexpected login token. Send /login to your bot to try again.",
    };
  }

  const bot = params.get("bot") ?? "";
  const botUsername = BOT_RE.test(bot) ? bot : undefined;

  const state = params.get("state") ?? "";
  const port = Number(params.get("port"));
  const localUrl =
    STATE_RE.test(state) && Number.isInteger(port) && port >= 1024 && port <= 65535
      ? `http://127.0.0.1:${port}/kite/callback?${new URLSearchParams({ request_token: token, state })}`
      : undefined;

  const telegramUrl =
    botUsername && START_PARAM_RE.test(token)
      ? `https://t.me/${botUsername}?start=${token}`
      : undefined;

  return {
    kind: "handoff",
    requestToken: token,
    localUrl,
    telegramUrl,
    botUsername,
    manualCommand: `/token ${token}`,
  };
}

const REPLY_KEYS = ["status", "action", "type"];
const REPLY_VALUE_RE = /^[A-Za-z0-9_-]{1,24}$/;
const REPLY_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const TOKEN_KEYS = ["request_token", "request_key"];
const MAX_OTHER_NAMES = 6;

/**
 * What Kite's return carried, for the page to show: status, action and type with their values,
 * whether there was a token (never the token itself) and the names only of anything else.
 * @param {URLSearchParams} params
 */
export function describeKiteReply(params) {
  /** @type {string[]} */
  const parts = [];
  for (const key of REPLY_KEYS) {
    const value = params.get(key);
    if (value === null) continue;
    parts.push(`${key}=${REPLY_VALUE_RE.test(value) ? value : "?"}`);
  }
  const tokenKey = TOKEN_KEYS.find((key) => (params.get(key) ?? "") !== "");
  parts.push(tokenKey ? `a token (${tokenKey})` : "no token");
  const others = [...new Set(params.keys())].filter(
    (key) => !REPLY_KEYS.includes(key) && !TOKEN_KEYS.includes(key),
  );
  const names = others.filter((key) => REPLY_NAME_RE.test(key)).slice(0, MAX_OTHER_NAMES);
  if (names.length > 0) parts.push(`also ${names.join(", ")}`);
  if (others.length > names.length) parts.push(`${others.length - names.length} more`);
  return `Kite sent back: ${parts.join(", ")}.`;
}

/**
 * Interprets the local server's JSON answer.
 * @param {unknown} body
 * @returns {{ ok: true, text: string } | { ok: false, text: string }}
 */
export function describeLocalResult(body) {
  if (typeof body !== "object" || body === null) {
    return { ok: false, text: "The bot on this computer gave an unexpected answer." };
  }
  const result =
    /** @type {{ ok?: unknown, userId?: unknown, duplicate?: unknown, error?: unknown }} */ (body);
  if (result.ok === true) {
    if (result.duplicate === true)
      return { ok: true, text: "Already logged in. You can close this tab." };
    const who = typeof result.userId === "string" ? ` as ${result.userId}` : "";
    return { ok: true, text: `Logged in${who}. Check Telegram, then close this tab.` };
  }
  const error =
    typeof result.error === "string" ? result.error : "The bot couldn't complete the login.";
  return { ok: false, text: error };
}
