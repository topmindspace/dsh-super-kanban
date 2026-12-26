// Run with pipefail. npm trust list dsh-super-kanban --json | node scripts/verify-npm-trust.mjs
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const required = {
  type: "github",
  repository: "topmindspace/dsh-super-kanban",
  file: "release.yml",
};
const allowed = new Set([...Object.keys(required), "permissions", "id"]);

export function verifyNpmTrust(input) {
  // npm 11.19 and 11.21 print one flattened object per connection. Parsing
  // the whole stream rejects multiple objects, including pretty-printed ones.
  let value;
  try {
    value = JSON.parse(input);
  } catch {
    // SyntaxError may contain the original input. Do not forward it.
    throw new Error("Expected one npm trust list entry.");
  }
  const entries = Array.isArray(value) ? value : [value];
  const [entry] = entries;
  if (entries.length !== 1 || !entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error("Expected one npm trust list entry.");
  }
  // Current CLI output omits expiry and activation. Reject unknown metadata
  // (including any future expiry fields) until its semantics are reviewed.
  if (Object.keys(entry).some(key => !allowed.has(key)) ||
      Object.entries(required).some(([key, expected]) => entry[key] !== expected)) {
    throw new Error("Unexpected npm trust fields or GitHub configuration.");
  }
  const { permissions } = entry;
  if (!Array.isArray(permissions) || !permissions.includes("createPackage") ||
      permissions.length !== new Set(permissions).size ||
      permissions.some(permission => permission !== "createPackage" && permission !== "createStagedPackage")) {
    throw new Error("Expected direct publish permission with optional staging.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.stdin.isTTY || process.argv.length !== 2) throw new Error();
    verifyNpmTrust(readFileSync(0, "utf8"));
    console.log("npm trust fields match the direct publishing policy. Activation and expiry are not verified.");
  } catch {
    console.error("npm trust check failed. Expected one GitHub entry for release.yml with direct publishing and no environment.");
    process.exitCode = 1;
  }
}
