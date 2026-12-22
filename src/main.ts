import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as secure } from "node:https";
import { z } from "zod";
import { admin, reader } from "./http.ts";
import { settings, Storage } from "./storage.ts";

const tls = z.strictObject({ cert: z.string(), key: z.string() });
const address = z.strictObject({
  host: z.string(),
  port: z.int().min(1).max(65535),
  tls: tls.optional(),
});
const config = settings
  .extend({ keyFile: z.string(), viewer: address, api: address })
  .parse(JSON.parse(readFileSync(process.argv[2]!, "utf8")));
process.umask(0o077);
const key = readFileSync(config.keyFile, "utf8").trim();
if (!/^[!-~]{32,512}$/.test(key)) throw Error("Invalid key");
const store = new Storage(config);
const servers = [config.viewer, config.api].map(({ host, port, tls }, i) => {
  if (!tls && host !== "127.0.0.1")
    throw Error("TLS required outside loopback");
  const handler = i ? admin(store, key) : reader(store);
  const server = tls
    ? secure(
        { cert: readFileSync(tls.cert), key: readFileSync(tls.key) },
        handler,
      )
    : createServer(handler);
  server.maxConnections = i ? 12 : 128;
  server.requestTimeout = 120000;
  server.listen(port, host);
  return server;
});
const timer = setInterval(() => {
  try {
    store.sweep();
  } catch {
    console.error("Storage sweep failed");
  }
}, 3600000);
function stop() {
  clearInterval(timer);
  Promise.all(
    servers.map(
      (s) => new Promise<void>((resolve) => s.close(() => resolve())),
    ),
  ).then(() => store.db.close());
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
