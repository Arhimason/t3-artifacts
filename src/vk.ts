import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { browserBridge } from "./vk-bridge.ts";

declare const VK_BROWSER_BRIDGE: string;
const bridge =
  typeof VK_BROWSER_BRIDGE === "string" ? VK_BROWSER_BRIDGE : browserBridge();
export const vkParents = [
  "https://vk.com",
  "https://vk.ru",
  "https://m.vk.com",
  "https://m.vk.ru",
  "https://web.vk.me",
  "https://vk.me",
].join(" ");
export const vkPrefix = "/vk/view/";

export function vkBridge(res: ServerResponse) {
  res.setHeader("Content-Type", "text/javascript; charset=utf-8");
  res.end(bridge);
}

// VK opens the same registered URL with a different fragment for each
// publication. Keep both the bridge and launch parameters outside the viewer.
export function vkLaunch(res: ServerResponse, base: string) {
  const nonce = randomBytes(18).toString("base64");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${vkParents}; frame-src ${new URL(vkPrefix, base).href}; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`,
  );
  res.end(`<!doctype html><html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Артефакты T3</title>
<style>
:root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif}
body{margin:0;display:grid;place-items:center;height:100vh;height:100dvh}
main{max-width:23em;padding:24px;text-align:center}
b{display:inline-grid;place-items:center;border-radius:18px;width:64px;height:64px;background:#07f;color:white;font-size:26px}
h1{font-size:1.4rem;margin:16px 0 8px}p{margin:0;opacity:.75}
iframe{width:100%;height:100%;border:0;position:fixed;inset:0;background:white}
</style></head><body>
<main><b>T3</b><h1>Артефакты T3</h1>
<p>Нажмите «Открыть в ВК» под сообщением с артефактом, чтобы посмотреть его здесь.</p></main>
<iframe title="Просмотр артефакта" hidden allowfullscreen referrerpolicy="no-referrer"></iframe>
<script nonce="${nonce}" src="/vk/bridge.js"></script>
<script nonce="${nonce}">
const viewer = document.querySelector("iframe");
const intro = document.querySelector("main");
const hint = document.querySelector("p");
const welcome = hint.textContent;
function show(fragment) {
  const token = String(fragment).replace(/^#/, "");
  const valid = /^[a-zA-Z0-9_-]{43}$/.test(token);
  intro.hidden = valid;
  viewer.hidden = !valid;
  if (valid) {
    const path = "${vkPrefix}" + token + "/";
    if (viewer.getAttribute("src") !== path) viewer.src = path;
  } else {
    viewer.removeAttribute("src");
    hint.textContent = token ? "Неверная ссылка. Откройте артефакт из сообщения в ВК." : welcome;
  }
}
show(location.hash);
window.addEventListener("hashchange", () => show(location.hash));
// A running Mini App can be reopened with a different hash. Ignore events
// originating in a child frame, even if their shape matches a bridge event.
function change(detail) {
  if (detail?.type === "VKWebAppChangeFragment" && typeof detail.data?.location === "string")
    show(detail.data.location);
}
window.addEventListener("message", event => {
  if (window.parent !== window && event.source === window.parent &&
      "${vkParents}".split(" ").includes(event.origin)) change(event.data);
});
window.addEventListener("VKWebAppEvent", event => change(event.detail));
if (window.vkBridge) {
  window.vkBridge.send("VKWebAppInit").catch(() => {});
}
</script></body></html>`);
}

export function vkMissing(res: ServerResponse) {
  res.writeHead(404, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self' ${vkParents}`,
  });
  res.end(`<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Публикация недоступна</title>
<main style="font:16px/1.5 system-ui;text-align:center;padding:15vh 24px">
<h2>Публикация недоступна</h2>Ссылка устарела или её отозвали. Попросите новую ссылку в чате.</main></html>`);
}
