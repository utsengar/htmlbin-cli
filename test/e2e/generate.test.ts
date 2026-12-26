// `generate` end to end against local stand-ins for the LLM endpoint and
// the htmlbin API.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { distAvailable, makeIsolatedEnv, parseJson, runCli } from "./helpers.js";

interface Call {
  method: string;
  path: string;
  body: any;
}

const PAGE = "<!doctype html><html><head><title>Q4 results</title></head><body>ok</body></html>";

describe.skipIf(!distAvailable())("generate e2e", () => {
  let server: Server;
  let base: string;
  let calls: Call[] = [];
  let reply = PAGE;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        calls.push({ method: req.method!, path: req.url!, body: raw ? JSON.parse(raw) : null });
        res.setHeader("content-type", "application/json");
        if (req.url === "/v1/chat/completions") {
          res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
        } else {
          res.end(JSON.stringify({ slug: "aB3xK7gPq", url: "https://htmlbin.dev/p/aB3xK7gPq" }));
        }
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());
  beforeEach(() => {
    calls = [];
    reply = PAGE;
  });

  async function generate(...args: string[]) {
    const { env, baseDir } = await makeIsolatedEnv();
    await mkdir(join(baseDir, ".htmlbin"), { recursive: true });
    await writeFile(join(baseDir, ".htmlbin", "config"), `api_url = "${base}"\n`);
    return runCli(["--output", "json", "generate", "--prompt", "secret plan", ...args], {
      cwd: baseDir,
      env: {
        ...env,
        HTMLBIN_TOKEN: `hb_${"a".repeat(43)}`,
        HTMLBIN_LLM_BASE_URL: `${base}/v1`,
        HTMLBIN_LLM_MODEL: "test-model",
      },
    });
  }

  it("publishes the generated page without the prompt", async () => {
    const r = await generate();
    expect(r.stderr).toBe("");
    expect(r.exitCode).toBe(0);
    expect(parseJson<{ slug: string }>(r.stdout)?.slug).toBe("aB3xK7gPq");
    const drop = calls.find((c) => c.path === "/api/drops")!;
    expect(drop.method).toBe("POST");
    expect(drop.body).toEqual({ html: PAGE, title: "Q4 results" });
  });

  it("--include-prompt publishes the prompt, also on an existing drop", async () => {
    await generate("--include-prompt");
    expect(calls.at(-1)!.body.context).toBe("secret plan");
    await generate("--include-prompt", "--slug", "aB3xK7gPq");
    expect(calls.at(-1)!.method).toBe("PUT");
    expect(calls.at(-1)!.body.context).toBe("secret plan");
  });

  it("publishes nothing when the reply is not HTML", async () => {
    reply = "Sorry, I can't do that.";
    const r = await generate();
    expect(r.exitCode).toBe(8);
    expect(calls.map((c) => c.path)).toEqual(["/v1/chat/completions"]);
  });

  it("rejects other backends", async () => {
    const r = await generate("--to", "gh-pages");
    expect(r.exitCode).toBe(7);
    expect(calls).toEqual([]);
  });
});
