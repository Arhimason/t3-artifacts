import { build } from "esbuild";
import { browserBridge } from "./src/vk-bridge.ts";

// The installed service is a single file, including the browser SDK.
await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  outfile: "dist/artifacts.mjs",
  define: { VK_BROWSER_BRIDGE: JSON.stringify(browserBridge()) },
});
