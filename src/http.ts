import { vkBridge, vkLaunch, vkMissing, vkParents, vkPrefix } from "./vk.ts";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, openSync } from "node:fs";
import type {
  IncomingMessage,
  ServerResponse,
  RequestListener,
} from "node:http";
import { extname } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  telegramNotice,
  telegramOrigin,
  telegramPath,
  telegramReady,
} from "./telegram.ts";
import { Failure, permanent, Storage, type Entry } from "./storage.ts";

const types: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  txt: "text/plain",
  md: "text/plain",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
};
const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const encode = (s: string) =>
  encodeURIComponent(s).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16),
  );
function route(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
): RequestListener {
  return (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    handler(req, res).catch((err) => {
      if (res.headersSent || res.destroyed) return res.destroy();
      const problem =
        err instanceof Failure
          ? err
          : new Failure(500, "publication_unavailable");
      if (problem.status === 500)
        console.warn("Artifact request failed", err?.code ?? "internal");
      res.writeHead(problem.status, {
        "Content-Type": "application/json",
        Connection: "close",
      });
      res.end(JSON.stringify({ error: problem.message }));
    });
  };
}
function missing(): never {
  throw new Failure(404, "publication_not_found");
}

export function admin(store: Storage, key: string) {
  const credential = Buffer.from("Bearer " + key);
  return route(async (req, res) => {
    const header = Buffer.from(req.headers.authorization ?? "");
    if (
      credential.length !== header.length ||
      !timingSafeEqual(header, credential)
    )
      throw new Failure(401, "unauthorized");
    const scope = req.headers["x-scope"];
    if (typeof scope !== "string" || !/^[\w-]{1,128}$/.test(scope))
      throw new Failure(400, "invalid_scope");
    const url = new URL(req.url!, "http://localhost");
    const path = /^\/v1\/artifacts(?:\/([a-f0-9-]{36}))?$/.exec(url.pathname);
    if (!path) missing();
    const id = path[1];
    const number = (s: string | null, min: number, max: number) => {
      if (!s || !/^\d+$/.test(s) || +s < min || +s > max)
        throw new Failure(400, "invalid_parameter");
      return +s;
    };
    let result;
    if (!id && req.method === "GET") {
      result = store.list(
        scope,
        number(url.searchParams.get("offset") ?? "0", 0, 1e9),
      );
    } else if (id && req.method === "DELETE") {
      result = store.remove(scope, id);
    } else if (id && req.method === "PATCH") {
      result = store.extend(
        scope,
        id,
        number(url.searchParams.get("days"), 1, 30),
      );
    } else if (id && req.method === "PUT") {
      const expected = number(url.searchParams.get("revision"), 0, 1e9);
      const token = req.headers["x-link-token"];
      if (
        expected === 0 &&
        typeof token === "string" &&
        /^[\w-]{43}$/.test(token)
      ) {
        const meta = await store.upload(scope, id, token, 0, req);
        result = { ...meta, url: store.config.base + token + "/" };
      } else if (expected > 0 && !token) {
        result = await store.upload(scope, id, undefined, expected, req);
      } else throw new Failure(400, "invalid_token");
    } else missing();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(result));
  });
}

export function reader(store: Storage) {
  const prefix = new URL(store.config.base).pathname;
  return route(async (req, res) => {
    const path = req.url!.split("?")[0]!;
    if (!["GET", "HEAD"].includes(req.method!)) missing();
    if (path === "/vk/" || path === "/vk")
      return vkLaunch(res, store.config.base);
    if (path === "/vk/bridge.js") return vkBridge(res);
    const vk = path.startsWith(vkPrefix);
    const launch = path === telegramPath;
    const assetPrefix = telegramPath + "files/";
    const telegram = launch || path.startsWith(assetPrefix);
    const base = telegram ? assetPrefix : vk ? vkPrefix : prefix;
    const parents = telegram ? telegramOrigin : vk ? vkParents : "";
    let token: string, suffix: string;
    if (launch) {
      const params = new URL(req.url!, "http://localhost").searchParams;
      const start = params.get("tgWebAppStartParam");
      if (!start) return telegramNotice(res, false);
      if (!/^[\w-]{43}$/.test(start)) return telegramNotice(res, true);
      token = start;
      suffix = "";
    } else {
      if (!path.startsWith(base)) missing();
      const match = /^([\w-]{43})\/(.*)$/.exec(path.slice(base.length));
      if (!match || (telegram && !match[2])) missing();
      token = match[1]!;
      suffix = match[2]!;
    }
    let row;
    try {
      row = store.resolve(token);
    } catch (error) {
      if (launch && error instanceof Failure && error.status === 404)
        return telegramNotice(res, true);
      if (vk && !suffix && error instanceof Failure && error.status === 404)
        return vkMissing(res);
      throw error;
    }
    const files: Entry[] = JSON.parse(row.entries);
    const root =
      files.length === 1
        ? files[0]!
        : files.find((f) => f.name === "index.html")!;
    const site = new URL(base, store.config.base).href;
    const directory = site + token + "/r" + row.rev + "/";
    if (!suffix) {
      const title = escape(row.title);
      const nonce = randomBytes(18).toString("base64");
      const url = directory + root.name.split("/").map(encode).join("/");
      const canView = Object.hasOwn(
        types,
        extname(root.name).slice(1).toLowerCase(),
      );
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; frame-src " +
          directory +
          `; frame-ancestors ${vk ? "'self' " + vkParents : telegram ? telegramOrigin : "'none'"}; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}'`,
      );
      const toolbar = row.view === "viewer" || !canView;
      res.end(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>
*{box-sizing:border-box}body{margin:0;height:100vh;height:100dvh;display:flex;flex-direction:column;font:15px system-ui;color:#14243a;background:#f5f7fb}
header{display:flex;align-items:center;flex-wrap:wrap;gap:10px 18px;padding:12px 18px;border-bottom:1px solid #ccd4df}
b{margin-right:auto;overflow-wrap:anywhere}small{color:#50617a}a,button{color:#174d99;text-decoration:none}button{border:0;font:inherit;cursor:pointer;background:none;padding:6px}iframe{width:100%;flex:1;border:0;background:white}
main{margin:auto;padding:36px;text-align:center}main a{display:block;padding:14px 24px;border-radius:10px;background:#174d99;color:white;overflow-wrap:anywhere}
</style>${telegram ? telegramReady(nonce) : ""}${toolbar ? `<header><b>${title}</b><small>${row.expires === permanent ? "Бессрочно" : "До " + new Date(row.expires).toISOString().slice(0, 16).replace("T", " ") + " UTC"}</small>${canView && files.length === 1 ? `<a href="${url}?download">Скачать</a>` : ""}${canView ? '<button type="button" hidden>На весь экран</button>' : ""}</header>` : ""}
${canView ? `<iframe sandbox="allow-scripts" title="${title}" src="${url}" allowfullscreen></iframe>` : `<main><a href="${url}?download">Скачать ${escape(root.name)}</a></main>`}
${
  toolbar && canView
    ? `<script nonce="${nonce}">
const button = document.querySelector("button");
const frame = document.querySelector("iframe");
if (document.fullscreenEnabled && frame.requestFullscreen) {
  button.hidden = false;
  button.onclick = () => frame.requestFullscreen().catch(() => { button.hidden = true; });
}
</script>`
    : ""
}</html>`);
      return;
    }
    if (!suffix.startsWith("r" + row.rev + "/")) missing();
    let name;
    try {
      name = decodeURIComponent(suffix.slice(suffix.indexOf("/") + 1));
    } catch {
      missing();
    }
    const asset = files.find((f) => f.name === name);
    if (!asset) missing();
    const ext = extname(asset.name).slice(1).toLowerCase();
    const mime = Object.hasOwn(types, ext) ? types[ext] : undefined;
    const download = !mime || req.url!.endsWith("?download");
    // Also sandbox direct document loads. The iframe alone cannot protect raw URLs.
    res.setHeader(
      "Content-Security-Policy",
      [
        "sandbox allow-scripts",
        "default-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'" + (parents ? " " + parents : ""),
        "script-src 'unsafe-inline' " + directory,
        "style-src 'unsafe-inline' " + directory,
        ...["img", "font", "media"].map(
          (t) => t + "-src data: blob: " + directory,
        ),
        "connect-src " + directory,
      ].join("; "),
    );
    // Sandboxed module scripts and data requests come from an opaque origin.
    res.setHeader("Access-Control-Allow-Origin", "null");
    res.setHeader(
      "Content-Type",
      download
        ? "application/octet-stream"
        : mime + (mime.startsWith("text/") ? "; charset=utf-8" : ""),
    );
    if (download)
      res.setHeader(
        "Content-Disposition",
        "attachment; filename*=UTF-8''" + encode(asset.name.split("/").at(-1)!),
      );
    let start = 0,
      end = asset.size - 1;
    res.setHeader("Accept-Ranges", "bytes");
    if (req.headers.range) {
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (!range || (!range[1] && !range[2]))
        throw new Failure(416, "invalid_range");
      start = range[1] ? +range[1] : Math.max(0, asset.size - Number(range[2]));
      if (range[1] && range[2]) end = Math.min(end, +range[2]);
      if (start > end) throw new Failure(416, "invalid_range");
      res.statusCode = 206;
      res.setHeader("Content-Range", `bytes ${start}-${end}/${asset.size}`);
    }
    if (req.method === "HEAD" || !asset.size) {
      res.setHeader("Content-Length", end - start + 1);
      res.end();
      return;
    }
    // Pin the pack before yielding to a concurrent update or expiry.
    const fd = openSync(store.path(row.pack), "r");
    res.setHeader("Content-Length", end - start + 1);
    await pipeline(
      createReadStream("", {
        fd,
        start: asset.offset + start,
        end: asset.offset + end,
      }),
      res,
    );
  });
}
