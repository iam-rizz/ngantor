import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HOOK = fileURLToPath(new URL("../dist/hook.mjs", import.meta.url));
const FIXTURES = fileURLToPath(
  new URL("../../../packages/core/test/fixtures/claude-code/", import.meta.url),
);
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");

type Seen = { url: string; auth: string | undefined; body: string };
let home: string;
let server: Server;
let seen: Seen[];
let respond: (req: IncomingMessage, res: import("node:http").ServerResponse) => void;
let base: string;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "ngantor-home-"));
  seen = [];
  respond = (_req, res) => {
    res.writeHead(202, { "content-type": "application/json" });
    res.end('{"ok":true}');
  };
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      seen.push({ url: req.url ?? "", auth: req.headers.authorization, body });
      respond(req, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(home, { recursive: true, force: true });
});

function run(stdin: string, env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; ms: number }>(
    (resolve) => {
      const t0 = Date.now();
      const child = spawn("node", [HOOK], {
        env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home, ...env },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c) => {
        stdout += c;
      });
      child.stderr.on("data", (c) => {
        stderr += c;
      });
      child.on("close", (code) => resolve({ code, stdout, stderr, ms: Date.now() - t0 }));
      child.stdin.end(stdin);
    },
  );
}

const cfgEnv = (url = base) => ({ NGANTOR_URL: url, NGANTOR_TOKEN: "ngt_live_abc" });
const logLines = () => {
  const p = join(home, ".ngantor", "hook.log");
  return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
};

describe("claude-code hook", () => {
  it("posts mapped event with bearer token", async () => {
    const r = await run(fixture("PreToolUse-read.json"), cfgEnv());
    expect(r.code).toBe(0);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("/ingest/claude-code");
    expect(seen[0]?.auth).toBe("Bearer ngt_live_abc");
    const ev = JSON.parse(seen[0]?.body ?? "{}");
    expect(ev.activity).toBe("research");
  });

  it("handles a trailing slash in the url", async () => {
    await run(fixture("PreToolUse-bash.json"), cfgEnv(`${base}/`));
    expect(seen[0]?.url).toBe("/ingest/claude-code");
  });

  it("reads config.json and lets env override it", async () => {
    mkdirSync(join(home, ".ngantor"), { recursive: true });
    writeFileSync(
      join(home, ".ngantor", "config.json"),
      JSON.stringify({ url: base, token: "ngt_live_file", detail: "none" }),
    );
    await run(fixture("PreToolUse-read.json"));
    expect(seen[0]?.auth).toBe("Bearer ngt_live_file");
    await run(fixture("PreToolUse-read.json"), { NGANTOR_TOKEN: "ngt_live_env" });
    expect(seen[1]?.auth).toBe("Bearer ngt_live_env");
  });

  it("exits 0 within 1.5 s when hub hangs", async () => {
    respond = () => {};
    const r = await run(fixture("PreToolUse-read.json"), cfgEnv());
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(1500);
    expect(logLines().join("\n")).toContain(" timeout ");
  });

  it("exits 0 when hub is down", async () => {
    const dead = createServer();
    await new Promise<void>((r) => dead.listen(0, "127.0.0.1", r));
    const port = (dead.address() as AddressInfo).port;
    await new Promise((r) => dead.close(r));
    const r = await run(fixture("PreToolUse-read.json"), cfgEnv(`http://127.0.0.1:${port}`));
    expect(r.code).toBe(0);
    expect(logLines().join("\n")).toContain(" network ");
  });

  it("exits 0 when url host does not resolve", async () => {
    const r = await run(fixture("PreToolUse-read.json"), cfgEnv("http://ngantor-test.invalid"));
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(1500);
  });

  it("exits 0 on 401 and writes one warning", async () => {
    respond = (_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end('{"error":"unauthorized"}');
    };
    const a = await run(fixture("PreToolUse-read.json"), cfgEnv());
    const b = await run(fixture("PreToolUse-read.json"), cfgEnv());
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    expect(logLines()).toHaveLength(1);
    expect(logLines()[0]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z unauthorized /);
  });

  it("logs clock warning on stale_event", async () => {
    respond = (_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end('{"error":"stale_event"}');
    };
    const r = await run(fixture("PreToolUse-read.json"), cfgEnv());
    expect(r.code).toBe(0);
    expect(logLines()[0]).toContain(
      " stale_event Hub menolak event: jam sistem melenceng lebih dari 5 menit",
    );
  });

  it("logs other http statuses once", async () => {
    respond = (_req, res) => {
      res.writeHead(429, { "content-type": "application/json" });
      res.end('{"error":"rate_limited"}');
    };
    await run(fixture("PreToolUse-read.json"), cfgEnv());
    expect(logLines()[0]).toContain(" http_429 ");
  });

  it("a newline-injecting hub cannot forge extra log lines", async () => {
    respond = (_req, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end('{"error":"x\\n2026-01-01T00:00:00Z unauthorized forged"}');
    };
    await run(fixture("PreToolUse-read.json"), cfgEnv());
    expect(logLines()).toHaveLength(1);
    expect(logLines()[0]).toContain(" http_500 Hub membalas 500");
    expect(logLines()[0]).not.toContain("forged");
  });

  it("falls back to detail none and logs bad_config once for an invalid detail", async () => {
    await run(fixture("PreToolUse-read.json"), { ...cfgEnv(), NGANTOR_DETAIL: "everything" });
    await run(fixture("PreToolUse-read.json"), { ...cfgEnv(), NGANTOR_DETAIL: "everything" });
    const body = JSON.parse(seen[0]?.body ?? "{}");
    expect(body.detail).toBeUndefined();
    const bad = logLines().filter((l) => l.includes(" bad_config "));
    expect(bad).toHaveLength(1);
    expect(bad[0]).toContain("detail");
  });

  it("exits 0 on malformed stdin and unknown hook event without network call", async () => {
    const a = await run("{not json", cfgEnv());
    const b = await run(JSON.stringify({ hook_event_name: "Whatever", session_id: "s" }), cfgEnv());
    const c = await run("", cfgEnv());
    expect([a.code, b.code, c.code]).toEqual([0, 0, 0]);
    expect(seen).toHaveLength(0);
  });

  it("exits 0 and does nothing without config", async () => {
    const r = await run(fixture("PreToolUse-read.json"));
    expect(r.code).toBe(0);
    expect(seen).toHaveLength(0);
    expect(logLines().join("\n")).toContain(" bad_config ");
  });

  it("writes nothing to stdout or stderr", async () => {
    const ok = await run(fixture("PreToolUse-read.json"), cfgEnv());
    respond = (_req, res) => {
      res.writeHead(401);
      res.end("{}");
    };
    const bad = await run(fixture("PreToolUse-read.json"), cfgEnv());
    const none = await run(fixture("PreToolUse-read.json"));
    for (const r of [ok, bad, none]) {
      expect(r.stdout).toBe("");
      expect(r.stderr).toBe("");
    }
  });
});
