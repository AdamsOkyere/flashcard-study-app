import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";

function parseEnvFile(contents) {
  const entries = [];

  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;

    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }

    entries.push([match[1], value]);
  }

  return entries;
}

let envFile;
try {
  envFile = await readFile(".env.local", "utf8");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

if (envFile) {
  for (const [name, value] of parseEnvFile(envFile)) {
    process.env[name] ??= value;
  }
}

const child = spawn("npx", ["--yes", "vercel", "dev", "--listen", "0.0.0.0:3000"], {
  stdio: "inherit",
  env: process.env,
});

child.on("error", (error) => {
  console.error("Could not start Vercel CLI:", error.message);
  process.exitCode = 1;
});

child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});

process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));
