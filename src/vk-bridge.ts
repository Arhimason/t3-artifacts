import { readFileSync } from "node:fs";

export function browserBridge() {
  const script = import.meta.resolve(
    "@vkontakte/vk-bridge/dist/browser.min.js",
  );
  const license = readFileSync(new URL("../LICENSE", script), "utf8");
  return (
    "/*! " +
    license +
    " */\n" +
    readFileSync(new URL(script), "utf8").replace(
      /\/\/# sourceMappingURL=.*$/,
      "",
    )
  );
}
