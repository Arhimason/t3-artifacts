import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import { randomUUID, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { admin, reader } from "../src/http.ts";
import { settings, Storage } from "../src/storage.ts";

for (const versions of [1, 2])
  test(
    "site, quota, replay, revision limit " +
      versions +
      ", expiry and revocation",
    async (t) => {
      const directory = mkdtempSync(join(tmpdir(), "web-pub-"));
      const serve = async (fn: RequestListener) => {
        const s = createServer(fn).listen(0, "127.0.0.1");
        await once(s, "listening");
        t.after(() => {
          s.closeAllConnections();
          s.close();
        });
        const address = s.address();
        assert.ok(address && typeof address === "object");
        return "http://127.0.0.1:" + address.port;
      };
      const config = settings.parse({
        directory,
        base: "http://127.0.0.1/a/",
        quotaBytes: 100,
        uploadBytes: 90,
        versions,
      });
      const store = new Storage(config);
      t.after(() => {
        store.db.close();
        rmSync(directory, { recursive: true });
      });
      const api = await serve(admin(store, "private"));
      const origin = await serve(reader(store));
      config.base = origin + "/a/";
      const id = randomUUID(),
        token = randomBytes(32).toString("base64url");
      const path = "/v1/artifacts/" + id;
      const headers = { authorization: "Bearer private", "x-scope": "one" };
      const upload = (
        rev: number,
        files: Record<string, string>,
        extra = "",
        scope = "one",
      ) =>
        fetch(api + path + "?revision=" + rev, {
          method: "PUT",
          headers: {
            ...headers,
            "x-scope": scope,
            ...(!rev && { "x-link-token": token }),
          },
          body:
            JSON.stringify({
              title: "<b>",
              view: "viewer",
              files: Object.entries(files).map(([name, value]) => ({
                name,
                size: Buffer.byteLength(value),
              })),
            }) +
            "\n" +
            Object.values(files).join("") +
            extra,
        });
      assert.equal((await fetch(origin + path, { headers })).status, 404);
      assert.equal((await fetch(api + path)).status, 401);
      for (const name of [
        "../outside",
        "/absolute",
        ".git/secrets",
        "dir\\bad",
      ])
        assert.equal((await upload(0, { [name]: "x" })).status, 422);
      assert.equal((await upload(0, { a: "X" }, "extra")).status, 400);
      const files = { "index.html": "hello", "img/a.png": "12345" };
      const { url } = await (await upload(0, files)).json();
      assert.equal(url, config.base + token + "/");
      assert.equal((await (await upload(0, files)).json()).revision, 1);
      const viewer = await fetch(url);
      const html = await viewer.text();
      assert.match(html, /sandbox="allow-scripts"/);
      assert.match(html, /<title>&lt;b&gt;<\/title>/);
      const nonce = html.match(/<script nonce="([^"]+)">/)?.[1];
      assert.ok(
        nonce &&
          viewer.headers
            .get("content-security-policy")
            ?.includes("'nonce-" + nonce + "'"),
      );
      assert.match(html, /requestFullscreen/);
      assert.match(
        viewer.headers.get("content-security-policy")!,
        /frame-ancestors 'none'/,
      );
      const vk = origin + "/vk/";
      assert.equal((await fetch(api + "/vk/")).status, 401);
      const vkShell = await fetch(vk + "?vk_user_id=123&sign=private");
      const shellHtml = await vkShell.text();
      assert.match(shellHtml, /VKWebAppInit/);
      assert.match(shellHtml, /VKWebAppChangeFragment/);
      assert.doesNotMatch(shellHtml, /private|vk_user_id/);
      assert.match(
        vkShell.headers.get("content-security-policy")!,
        /frame-ancestors https:\/\/vk\.com https:\/\/vk\.ru /,
      );
      const sdk = await fetch(vk + "bridge.js");
      assert.match(sdk.headers.get("content-type")!, /javascript/);
      assert.match(await sdk.text(), /window.vkBridge/);
      const vkURL = vk + "view/" + token + "/";
      const vkViewer = await fetch(vkURL);
      assert.match(
        vkViewer.headers.get("content-security-policy")!,
        /frame-ancestors 'self' https:\/\/vk\.com/,
      );
      const vkContent = await vkViewer.text();
      assert.match(vkContent, /sandbox="allow-scripts"/);
      assert.ok(vkContent.includes(vkURL + "r1/index.html"));
      const vkResource = await fetch(vkURL + "r1/index.html");
      const policy = vkResource.headers.get("content-security-policy")!;
      assert.match(policy, /sandbox allow-scripts/);
      assert.match(policy, /frame-ancestors 'self' https:\/\/vk\.com/);
      assert.doesNotMatch(policy, /telegram\.org|allow-same-origin/);
      assert.equal(await vkResource.text(), "hello");
      assert.equal((await fetch(vk + "view/bad/")).status, 404);
      const launch = origin + "/telegram/?tgWebAppStartParam=";
      assert.match(await (await fetch(launch)).text(), /Артефакты T3/);
      assert.equal((await fetch(launch + "bad")).status, 404);
      assert.equal((await fetch(api + "/telegram/")).status, 401);
      const mini = await fetch(launch + token + "&tgWebAppData=private");
      const app = await mini.text();
      assert.match(
        mini.headers.get("content-security-policy")!,
        /frame-ancestors https:\/\/web\.telegram\.org;/,
      );
      assert.doesNotMatch(app, /private/);
      assert.match(app, /web_app_ready/);
      assert.match(app, /sandbox="allow-scripts"/);
      const mobileRoot = origin + "/telegram/files/" + token + "/r1/";
      assert.ok(app.includes(mobileRoot + "index.html"));
      const resource = await fetch(mobileRoot + "index.html");
      assert.equal(await resource.text(), "hello");
      assert.match(
        resource.headers.get("content-security-policy")!,
        /frame-ancestors 'self' https:\/\/web\.telegram\.org;/,
      );
      const root = url + "r1/";
      assert.doesNotMatch(
        (await fetch(root + "index.html")).headers.get(
          "content-security-policy",
        )!,
        /telegram\.org/,
      );
      assert.equal(
        (await fetch(root + "index.html")).headers
          .get("content-security-policy")
          ?.includes("sandbox allow-scripts"),
        true,
      );
      assert.equal(
        await (
          await fetch(root + "img/a.png", { headers: { range: "bytes=1-3" } })
        ).text(),
        "234",
      );
      assert.equal((await upload(1, files, "", "other")).status, 404);
      assert.equal((await upload(1, { a: "x".repeat(91) })).status, 413);
      store.config.quotaBytes = 12;
      assert.equal((await upload(1, { a: "x".repeat(14) })).status, 507);
      assert.equal(await (await fetch(root + "index.html")).text(), "hello");
      store.config.quotaBytes = 100;
      const updated = { "index.html": "мир" };
      assert.equal((await upload(1, updated)).status, 200);
      assert.equal((await upload(1, files)).status, 409);
      assert.equal((await fetch(root + "index.html")).status, 404);
      assert.equal((await fetch(mobileRoot + "index.html")).status, 404);
      assert.equal((await fetch(vkURL + "r1/index.html")).status, 404);
      assert.match(await (await fetch(vkURL)).text(), /r2\/index.html/);
      assert.match(
        await (await fetch(launch + token)).text(),
        /r2\/index.html/,
      );
      assert.equal(await (await fetch(url + "r2/index.html")).text(), "мир");
      const packs = () =>
        readdirSync(directory).filter((n) => n.endsWith(".pack")).length;
      assert.equal(packs(), versions);
      assert.equal(
        (await (await fetch(api + "/v1/artifacts", { headers })).json()).items
          .length,
        1,
      );
      assert.equal(
        (await fetch(api + path + "?days=30", { method: "PATCH", headers }))
          .status,
        200,
      );
      assert.equal((await upload(2, { "счёт.pdf": "PDF" })).status, 200);
      const download = await fetch(url + "r3/счёт.pdf");
      assert.equal(
        download.headers.get("content-type"),
        "application/octet-stream",
      );
      assert.match(
        download.headers.get("content-disposition")!,
        /^attachment; filename\*=UTF-8''%/,
      );
      assert.equal(await download.text(), "PDF");
      assert.equal(
        (await fetch(url + "r3/счёт.pdf", { method: "HEAD" })).headers.get(
          "content-length",
        ),
        "3",
      );
      assert.equal(
        (await fetch(url + "r3/счёт.pdf", { headers: { range: "bytes=5-" } }))
          .status,
        416,
      );
      if (versions === 1) {
        store.db.exec("UPDATE artifacts SET expires=0");
        assert.equal((await fetch(url)).status, 404);
        store.sweep();
      } else await fetch(api + path, { method: "DELETE", headers });
      assert.equal(packs(), 0);
      const gone = await fetch(vkURL);
      assert.equal(gone.status, 404);
      assert.match(await gone.text(), /Публикация недоступна/);
      const dead = await fetch(launch + token);
      assert.equal(dead.status, 404);
      assert.match(await dead.text(), /Публикация недоступна/);
      assert.equal((await fetch(url)).status, 404);
    },
  );

test("only local configuration pins a publication and unpin restores lifetime", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pub-pin-"));
  const config = settings.parse({ directory, base: "https://example.org/a/" });
  const id = randomUUID();
  let store = new Storage(config);
  t.after(() => {
    store.db.close();
    rmSync(directory, { recursive: true });
  });
  store.db
    .prepare(
      "INSERT INTO artifacts VALUES (?, 'scope', 'digest','Test','viewer',7,?,?,1)",
    )
    .run(id, Date.now(), Date.now() + 86400000);
  store.db.close();
  store = new Storage({ ...config, pinned: [id] });
  const expires = () =>
    Number(store.db.prepare("SELECT expires FROM artifacts").get()!.expires);
  assert.equal(expires(), Number.MAX_SAFE_INTEGER);
  store.db.close();
  store = new Storage(config);
  assert.ok(
    expires() > Date.now() + 6 * 86400000 &&
      expires() <= Date.now() + 7 * 86400000,
  );
});
