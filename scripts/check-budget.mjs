// Guards the "lightweight" constraints for the UI:
//   - HTML + CSS + JS (including the service worker) stays under 112 KiB uncompressed
//   - no innerHTML-style sinks (feed text is always set via textContent)
//   - no third-party scripts or stylesheets
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LIMIT_BYTES = 112 * 1024;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pub = join(root, "public");
const failures = [];

const shipped = readdirSync(pub).filter((f) => [".html", ".css", ".js"].includes(extname(f)));
const total = shipped.reduce((sum, f) => sum + statSync(join(pub, f)).size, 0);
console.log(`UI payload: ${total} bytes (${shipped.join(", ")}), limit ${LIMIT_BYTES}`);
if (total > LIMIT_BYTES) failures.push(`payload ${total} B exceeds ${LIMIT_BYTES} B`);

const sinks = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/;
for (const f of shipped.filter((f) => f.endsWith(".js"))) {
  if (sinks.test(readFileSync(join(pub, f), "utf8"))) failures.push(`${f} uses an HTML injection sink`);
}

const html = readFileSync(join(pub, "index.html"), "utf8");
if (/<(script|link)[^>]+(src|href)=["']https?:\/\//i.test(html)) {
  failures.push("index.html loads a third-party script or stylesheet");
}

if (failures.length) {
  console.error(failures.map((f) => `FAIL ${f}`).join("\n"));
  process.exit(1);
}
console.log("budget ok");
