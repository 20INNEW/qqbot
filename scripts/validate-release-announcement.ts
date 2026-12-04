import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { RELEASE_MANIFEST, releasesFromManifest } from "../src/release-note.js";

function manifestItems(value: unknown): { id?: string; text?: string }[] {
  return Array.isArray(value) ? value : value && typeof value === "object" ? [value as { id?: string; text?: string }] : [];
}

// Offline pre-commit validation. No transport/config imports, no model or public output.
try {
  if (fs.existsSync(RELEASE_MANIFEST)) {
    const raw = JSON.parse(fs.readFileSync(RELEASE_MANIFEST, "utf8"));
    if (!releasesFromManifest(raw)) throw new Error("invalid public note");
    let previous: unknown;
    try { previous = JSON.parse(execFileSync("git", ["show", `HEAD:${RELEASE_MANIFEST}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })); } catch {}
    const prior = new Map(manifestItems(previous).map(item => [item.id, item.text]));
    for (const item of manifestItems(raw)) {
      if (prior.has(item.id) && prior.get(item.id) !== item.text) throw new Error("immutable ID reused");
    }
  }
} catch {
  console.error("Release manifest rejected: use safe plain Chinese text, <=150 Unicode characters including prefix, and a new immutable ID for new text.");
  process.exitCode = 1;
}
