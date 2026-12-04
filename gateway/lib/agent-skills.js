// Skill bytes for /.well-known/agent-skills (#1619). The published file is skills/jiajia/SKILL.md
// in this repository (the same path and text as #1618). Digest is SHA-256 of those exact UTF-8 bytes.
// Node reads the file. The Worker bundle loads it as a text module (wrangler.jsonc rules).
// workerd's URL parser rejects a file: base ("Invalid URL string."), so `new URL` stays inside the
// read callback: that throw is how the Worker falls through to the text module. Do not hoist it.
// local-workerd.mjs copies those rules into its temp config. Without them the bundle fails, and
// `wrangler dev` still accepts connections and never answers, so the ready probe hangs.
// Discovery index is the Cloudflare draft v0.2.0 (one skill-md artifact). The zip is a separate
// upload file for Claude web and ChatGPT, not an index entry: their zip wants a top-level folder,
// while an RFC archive puts SKILL.md at the root.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { zipStored } from "./zip-stored.js";

/** Node reads the file. A throw (missing file, or workerd rejecting the file: URL) loads the text module. */
export async function skillBytes(read, loadText) {
  try {
    return read();
  } catch {
    const mod = await loadText();
    if (typeof mod?.default !== "string") throw new Error("skill markdown");
    return mod.default;
  }
}

export const SKILL_MD = await skillBytes(
  () => readFileSync(new URL("../../skills/jiajia/SKILL.md", import.meta.url), "utf8"),
  () => import("../../skills/jiajia/SKILL.md"),
);
export const DISCOVERY_SCHEMA = "https://schemas.agentskills.io/discovery/0.2.0/schema.json";
export const SKILL_INDEX_PATH = "/.well-known/agent-skills/index.json";
export const SKILL_FILE_PATH = "/.well-known/agent-skills/jiajia/SKILL.md";
export const SKILL_ZIP_PATH = "/.well-known/agent-skills/jiajia.zip";
export const SKILL_PATHS = [SKILL_INDEX_PATH, SKILL_FILE_PATH, SKILL_ZIP_PATH];

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Single-line name and description from SKILL.md frontmatter. */
export function skillFrontmatter(markdown) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(markdown);
  const block = m?.[1] ?? "";
  const name = /^name:[ \t]*(\S+)\s*$/m.exec(block)?.[1];
  const description = /^description:[ \t]*(.+)\s*$/m.exec(block)?.[1]?.trim();
  if (!name || !NAME_RE.test(name) || name.length > 64) throw new Error("skill name");
  if (!description || description.length > 1024) throw new Error("skill description");
  return { name, description };
}

export const SKILL_FRONTMATTER = skillFrontmatter(SKILL_MD);
export const SKILL_SHA256 = createHash("sha256").update(SKILL_MD).digest("hex");

/** Every top-level `key: value` line in the frontmatter, in file order. Nested YAML is not used in this file. */
export function skillFrontmatterFields(markdown) {
  const matched = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(markdown);
  if (!matched) throw new Error("skill frontmatter");
  const fields = {};
  for (const line of matched[1].split(/\r?\n/)) {
    if (!line) continue;
    const kv = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line);
    if (!kv) throw new Error("skill frontmatter");
    fields[kv[1]] = kv[2].trim();
  }
  return fields;
}

export const SKILL_FIELDS = skillFrontmatterFields(SKILL_MD);
if (SKILL_FIELDS.name !== SKILL_FRONTMATTER.name || SKILL_FIELDS.description !== SKILL_FRONTMATTER.description) {
  throw new Error("skill frontmatter");
}
/** skill:// URI whose authority is the skill name. Same bytes as the well-known file (#1660). */
export const SKILL_URI = `skill://${SKILL_FRONTMATTER.name}/SKILL.md`;
/** UTF-8 byte length of SKILL_MD, the same bytes SKILL_SHA256 covers. */
export const SKILL_SIZE = new TextEncoder().encode(SKILL_MD).byteLength;
/** Matches the well-known Cache-Control max-age. MCP ttlMs is this times 1000. */
export const SKILL_CACHE_SECONDS = 300;

/** One MCP Skill entry. frontmatter is every field in the file, not a second copy of the prose. */
export function skillEntry() {
  return {
    uri: SKILL_URI,
    frontmatter: { ...SKILL_FIELDS },
    resources: [{ uri: SKILL_URI, digest: `sha256:${SKILL_SHA256}`, size: SKILL_SIZE }],
  };
}

export function skillIndex() {
  return {
    $schema: DISCOVERY_SCHEMA,
    skills: [{
      name: SKILL_FRONTMATTER.name,
      type: "skill-md",
      description: SKILL_FRONTMATTER.description,
      url: SKILL_FILE_PATH,
      digest: `sha256:${SKILL_SHA256}`,
    }],
  };
}

export const SKILL_INDEX_BODY = JSON.stringify(skillIndex());
// Upload layout: jiajia/SKILL.md. Folder name matches frontmatter name (Claude and ChatGPT both require that).
export const SKILL_ZIP = zipStored([{ name: `${SKILL_FRONTMATTER.name}/SKILL.md`, data: SKILL_MD }]);
