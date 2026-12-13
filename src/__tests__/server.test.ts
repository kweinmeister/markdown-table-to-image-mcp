import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

interface TextContentItem {
  type: "text";
  text: string;
}

interface ImageContentItem {
  type: "image";
  data: string;
  mimeType: string;
}

type ToolContentItem = TextContentItem | ImageContentItem;

interface ToolCallResult {
  content?: ToolContentItem[];
  isError?: boolean;
}

interface JsonSchemaProperty {
  type?: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
}

class StdioMcpClient {
  private proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (res: JsonRpcResponse) => void; reject: (err: Error) => void }
  >();
  private stderrChunks: string[] = [];
  public nonJsonStdoutLines: string[] = [];

  constructor(command: string, args: string[]) {
    this.proc = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    });

    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as JsonRpcResponse;
        if (typeof msg.id === "number") {
          const waiter = this.pending.get(msg.id);
          if (waiter) {
            this.pending.delete(msg.id);
            waiter.resolve(msg);
          }
        }
      } catch {
        this.nonJsonStdoutLines.push(trimmed);
      }
    });

    this.proc.stderr.on("data", (chunk: Buffer) => {
      this.stderrChunks.push(chunk.toString("utf8"));
    });

    this.proc.on("exit", (code, signal) => {
      for (const [, waiter] of this.pending) {
        waiter.reject(new Error(`MCP server exited unexpectedly (code=${code}, signal=${signal})`));
      }
      this.pending.clear();
    });
  }

  private send(message: Record<string, unknown>): void {
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  clearStderr(): void {
    this.stderrChunks = [];
  }

  getStderr(): string {
    return this.stderrChunks.join("");
  }

  request(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 15000,
  ): Promise<JsonRpcResponse> {
    const id = this.nextId++;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for response to ${method} (id=${id})`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      this.send({
        jsonrpc: "2.0",
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      });
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.send({
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    });
  }

  async closeOnEof(timeoutMs = 3000): Promise<number | null> {
    if (this.proc.exitCode !== null) return this.proc.exitCode;
    return await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        this.proc.kill("SIGTERM");
        const killTimer = setTimeout(() => {
          this.proc.kill("SIGKILL");
        }, 1000);
        this.proc.once("exit", (code) => {
          clearTimeout(killTimer);
          resolve(code);
        });
      }, timeoutMs);

      this.proc.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });

      this.proc.stdin.end();
    });
  }
}

const SAMPLE_TABLE = `
| Service | Status | Latency |
| :--- | :---: | ---: |
| **API** | Active | 12ms |
| \`Worker\` | Pending | 45ms |
`;

describe("MCP Server Stdio E2E", () => {
  let client: StdioMcpClient;
  let tmpDir: string;

  async function callRenderTool(args: Record<string, unknown>): Promise<JsonRpcResponse> {
    return client.request("tools/call", {
      name: "markdown_table_to_image",
      arguments: args,
    });
  }

  function extractContent(res: JsonRpcResponse): ToolContentItem[] {
    expect(res.error).toBeUndefined();
    const result = res.result as ToolCallResult | undefined;
    expect(result?.isError).not.toBe(true);
    expect(Array.isArray(result?.content)).toBe(true);
    return result?.content ?? [];
  }

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "md-table-mcp-e2e-"));
    const customEntry = process.env.MCP_SERVER_ENTRY;
    if (customEntry) {
      client = new StdioMcpClient(process.execPath, [path.resolve(process.cwd(), customEntry)]);
    } else {
      const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
      const serverEntry = path.resolve(process.cwd(), "src", "server.ts");
      client = new StdioMcpClient(tsxBin, [serverEntry]);
    }

    const initRes = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "vitest-mcp-client", version: "1.0.0" },
    });

    expect(initRes.error).toBeUndefined();
    const protocolVersion = initRes.result?.protocolVersion;
    expect(typeof protocolVersion).toBe("string");
    expect(String(protocolVersion).length).toBeGreaterThan(0);
    expect(initRes.result?.capabilities).toMatchObject({
      tools: expect.any(Object),
    });
    expect(initRes.result?.serverInfo).toMatchObject({
      name: "markdown-table-to-image-mcp",
      version: "1.0.0",
    });

    client.notify("notifications/initialized");
  }, 20000);

  afterEach(() => {
    expect(client.nonJsonStdoutLines).toEqual([]);
  });

  afterAll(async () => {
    const exitCode = await client?.closeOnEof();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    expect(exitCode).toBe(0);
  });

  it("lists the markdown_table_to_image tool with full schema, constraints, and annotations", async () => {
    const res = await client.request("tools/list", {});
    expect(res.error).toBeUndefined();

    const tools = res.result?.tools as Array<{
      name: string;
      description?: string;
      annotations?: Record<string, unknown>;
      inputSchema?: {
        type?: string;
        required?: string[];
        properties?: Record<string, JsonSchemaProperty>;
      };
    }>;

    expect(Array.isArray(tools)).toBe(true);
    const tool = tools.find((t) => t.name === "markdown_table_to_image");
    expect(tool).toBeDefined();
    expect(tool?.description).toContain("Markdown table");
    expect(tool?.annotations).toMatchObject({
      title: "Markdown Table to Image",
      idempotentHint: true,
      openWorldHint: false,
      destructiveHint: false,
    });

    expect(tool?.inputSchema?.type).toBe("object");
    expect(tool?.inputSchema?.required).toEqual(["markdown"]);

    const props = tool?.inputSchema?.properties ?? {};
    for (const expectedProp of [
      "markdown",
      "title",
      "subtitle",
      "footer",
      "theme",
      "aspectRatio",
      "scale",
      "customWidth",
      "transparentBackground",
      "transparentCanvas",
      "zebraStriping",
      "statusBadges",
      "format",
      "outputPath",
    ]) {
      expect(props).toHaveProperty(expectedProp);
    }

    expect(props.theme?.enum).toEqual([
      "glassmorphism",
      "slate-dark",
      "minimalist-light",
      "emerald-glow",
      "synthwave",
      "editorial",
    ]);
    expect(props.aspectRatio?.enum).toEqual(["auto", "16:9", "1:1", "9:16"]);
    expect(props.format?.enum).toEqual(["png", "webp", "jpeg"]);
    expect(props.scale?.minimum).toBe(0.5);
    expect(props.scale?.maximum).toBe(4);
    expect(props.customWidth?.minimum).toBe(200);
    expect(props.customWidth?.maximum).toBe(3840);
  });

  it("renders a markdown table to an inline base64 PNG image", async () => {
    const res = await callRenderTool({
      markdown: SAMPLE_TABLE,
      title: "E2E PNG Test",
      theme: "editorial",
      scale: 1,
      customWidth: 500,
    });

    const content = extractContent(res);
    expect(content).toHaveLength(1);
    const item = content[0];
    expect(item.type).toBe("image");
    if (item.type === "image") {
      expect(item.mimeType).toBe("image/png");
      const buf = Buffer.from(item.data, "base64");
      expect(buf.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    }
  });

  it.each([
    {
      format: "webp",
      mimeType: "image/webp",
      assertMagic: (buf: Buffer) => {
        expect(buf.toString("ascii", 0, 4)).toBe("RIFF");
        expect(buf.toString("ascii", 8, 12)).toBe("WEBP");
      },
    },
    {
      format: "jpeg",
      mimeType: "image/jpeg",
      assertMagic: (buf: Buffer) => {
        expect(buf.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      },
    },
  ])(
    "supports $format output format with $mimeType MIME type",
    async ({ format, mimeType, assertMagic }) => {
      const res = await callRenderTool({
        markdown: SAMPLE_TABLE,
        format,
        scale: 1,
        customWidth: 400,
      });

      const content = extractContent(res);
      expect(content).toHaveLength(1);
      const item = content[0];
      expect(item.type).toBe("image");
      if (item.type === "image") {
        expect(item.mimeType).toBe(mimeType);
        assertMagic(Buffer.from(item.data, "base64"));
      }
    },
  );

  it("writes auto-height and fixed aspectRatio images to outputPath with dimension summaries", async () => {
    const autoPath = path.join(tmpDir, "nested", "subdir", "auto-card.png");
    const autoRes = await callRenderTool({
      markdown: SAMPLE_TABLE,
      theme: "minimalist-light",
      scale: 1,
      customWidth: 500,
      outputPath: autoPath,
    });

    expect(fs.existsSync(autoPath)).toBe(true);
    const autoDiskBytes = fs.readFileSync(autoPath);
    expect(autoDiskBytes.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const autoContent = extractContent(autoRes);
    expect(autoContent).toHaveLength(2);
    expect(autoContent[0].type).toBe("text");
    if (autoContent[0].type === "text") {
      expect(autoContent[0].text).toContain(autoPath);
      expect(autoContent[0].text).toContain(`${autoDiskBytes.length} bytes`);
      expect(autoContent[0].text).toContain("500px width (auto height)");
    }
    expect(autoContent[1].type).toBe("image");
    if (autoContent[1].type === "image") {
      expect(autoContent[1].mimeType).toBe("image/png");
      expect(Buffer.from(autoContent[1].data, "base64")).toEqual(autoDiskBytes);
    }

    const widePath = path.join(tmpDir, "wide-16-9.png");
    const wideRes = await callRenderTool({
      markdown: SAMPLE_TABLE,
      theme: "slate-dark",
      aspectRatio: "16:9",
      scale: 1,
      customWidth: 800,
      outputPath: widePath,
    });

    expect(fs.existsSync(widePath)).toBe(true);
    const wideContent = extractContent(wideRes);
    expect(wideContent).toHaveLength(2);
    expect(wideContent[0].type).toBe("text");
    if (wideContent[0].type === "text") {
      expect(wideContent[0].text).toContain("800x450");
    }
  });

  it("caches by styling options while excluding outputPath from the cache key", async () => {
    const baseArgs = {
      markdown: "| K | V |\n| --- | --- |\n| cache | contract |",
      theme: "slate-dark",
      scale: 1,
      customWidth: 400,
    };

    client.clearStderr();
    const first = extractContent(await callRenderTool(baseArgs));
    expect(client.getStderr()).toContain("cache MISS");

    client.clearStderr();
    const second = extractContent(await callRenderTool(baseArgs));
    expect(client.getStderr()).toContain("cache HIT");

    const firstImg = first[0];
    const secondImg = second[0];
    expect(firstImg.type).toBe("image");
    expect(secondImg.type).toBe("image");
    if (firstImg.type === "image" && secondImg.type === "image") {
      expect(secondImg.data).toBe(firstImg.data);
    }

    // Adding outputPath should still HIT the same cache entry
    client.clearStderr();
    const cachedOutPath = path.join(tmpDir, "cached-hit.png");
    const withOutput = extractContent(
      await callRenderTool({ ...baseArgs, outputPath: cachedOutPath }),
    );
    expect(client.getStderr()).toContain("cache HIT");
    expect(fs.existsSync(cachedOutPath)).toBe(true);
    const withOutputImg = withOutput[1];
    if (firstImg.type === "image" && withOutputImg?.type === "image") {
      expect(withOutputImg.data).toBe(firstImg.data);
    }

    // Changing a styling option must MISS the cache and produce different bytes
    client.clearStderr();
    const rethemed = extractContent(await callRenderTool({ ...baseArgs, theme: "editorial" }));
    expect(client.getStderr()).toContain("cache MISS");
    const rethemedImg = rethemed[0];
    if (firstImg.type === "image" && rethemedImg.type === "image") {
      expect(rethemedImg.data).not.toBe(firstImg.data);
    }
  });

  it("returns an error tool result for invalid markdown input", async () => {
    const res = await callRenderTool({
      markdown: "this is not a valid markdown table",
    });

    expect(res.error).toBeUndefined();
    const result = res.result as ToolCallResult | undefined;
    expect(result?.isError).toBe(true);
    const first = result?.content?.[0];
    expect(first?.type).toBe("text");
    if (first?.type === "text") {
      expect(first.text).toContain("Failed to render markdown table");
    }
  });

  it("rejects out-of-range tool arguments with an MCP validation error", async () => {
    const res = await callRenderTool({
      markdown: SAMPLE_TABLE,
      scale: 99,
    });

    if (res.error) {
      expect(res.error.code).toBe(-32602);
    } else {
      const result = res.result as ToolCallResult | undefined;
      expect(result?.isError).toBe(true);
      const first = result?.content?.[0];
      expect(first?.type).toBe("text");
      if (first?.type === "text") {
        expect(first.text.length).toBeGreaterThan(0);
      }
    }
  });

  it("returns errors for unknown tool names and unknown methods", async () => {
    const unknownTool = await client.request("tools/call", {
      name: "nonexistent_tool",
      arguments: {},
    });
    if (unknownTool.error) {
      expect(unknownTool.error.code).toBe(-32602);
    } else {
      const result = unknownTool.result as ToolCallResult | undefined;
      expect(result?.isError).toBe(true);
      const first = result?.content?.[0];
      expect(first?.type).toBe("text");
      if (first?.type === "text") {
        expect(first.text).toContain("nonexistent_tool");
      }
    }

    const unknownMethod = await client.request("nonexistent/method", {});
    expect(unknownMethod.error).toBeDefined();
    expect(unknownMethod.error?.code).toBe(-32601);
  });
});
