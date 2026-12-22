import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";

export const telegramOrigin = "https://web.telegram.org";
export const telegramPath = "/telegram/";

// Only the trusted wrapper talks to the host. No remote JS, identity or bot
// credentials are needed for a read-only viewer. Only a link token is accepted.
export function telegramReady(nonce: string) {
  return `<script nonce="${nonce}">
(function () {
  const params = new URLSearchParams(location.hash.slice(1));
  if (!new URLSearchParams(location.search).has("tgWebAppStartParam")) {
    const token = params.get("tgWebAppStartParam") ||
      new URLSearchParams(params.get("tgWebAppData") || "").get("start_param");
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      location.replace("?tgWebAppStartParam=" + token);
      return;
    }
  }
  function send(eventType) {
    try {
      const data = JSON.stringify({eventType, eventData:{}});
      if (window.TelegramWebviewProxy?.postEvent) window.TelegramWebviewProxy.postEvent(eventType, "{}");
      else if (window.external?.notify) window.external.notify(data);
      else if (window.parent !== window) window.parent.postMessage(data, "${telegramOrigin}");
    } catch {}
  }
  send("web_app_ready");
  send("web_app_expand");
})();
</script>`;
}

export function telegramNotice(res: ServerResponse, unavailable: boolean) {
  const nonce = randomBytes(18).toString("base64");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${telegramOrigin}; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`,
  );
  if (unavailable) res.statusCode = 404;
  res.end(`<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>T3 · Артефакты</title>
<style>
:root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif}
body{display:grid;place-items:center;margin:0;min-height:100vh;min-height:100dvh}
main{max-width:23em;padding:24px;text-align:center}
svg{color:#269bd9}h1{font-size:1.45rem;margin:16px 0 8px}p{margin:0;opacity:.75}
</style>
<main><svg width="68" height="68" viewBox="0 0 64 64" fill="none" aria-hidden="true">
<rect width="64" height="64" rx="19" fill="currentColor"/>
<path d="m12 25 20-11 20 11-20 11zM13 33l19 10 19-10M13 41l19 10 19-10" stroke="white" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></svg>
<h1>${unavailable ? "Публикация недоступна" : "Артефакты T3"}</h1>
<p>${unavailable ? "Возможно, ссылка устарела или её отозвали. Попросите новую ссылку в чате." : "Нажмите «Открыть в Telegram» под сообщением с артефактом, чтобы посмотреть его здесь."}</p></main>
${telegramReady(nonce)}</html>`);
}
