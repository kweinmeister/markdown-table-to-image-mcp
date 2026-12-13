import { describe, expect, it } from "vitest";
import { RenderOptionsSchema } from "../schemas.js";

const SAMPLE_TABLE = `
| Service | Status | Latency |
| :--- | :---: | ---: |
| **API** | Active | 12ms |
`;

describe("RenderOptionsSchema validation", () => {
  it("applies expected defaults for minimal input", () => {
    const parsed = RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE });
    expect(parsed.theme).toBe("glassmorphism");
    expect(parsed.aspectRatio).toBe("auto");
    expect(parsed.scale).toBe(2);
    expect(parsed.customWidth).toBe(800);
    expect(parsed.transparentBackground).toBe(false);
    expect(parsed.transparentCanvas).toBe(false);
    expect(parsed.zebraStriping).toBe(true);
    expect(parsed.statusBadges).toBe(true);
    expect(parsed.format).toBe("png");
  });

  it("rejects out-of-range numeric bounds, non-integer width, and unknown enums", () => {
    expect(() => RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, scale: 0.1 })).toThrow();
    expect(() => RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, scale: 5 })).toThrow();
    expect(() => RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, customWidth: 100 })).toThrow();
    expect(() =>
      RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, customWidth: 4000 }),
    ).toThrow();
    expect(() =>
      RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, customWidth: 800.5 }),
    ).toThrow();
    expect(() =>
      RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, theme: "nonexistent" }),
    ).toThrow();
    expect(() => RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, format: "gif" })).toThrow();
    expect(() =>
      RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, aspectRatio: "4:3" }),
    ).toThrow();
  });

  it("enforces string length limits for markdown, metadata, and outputPath", () => {
    expect(() => RenderOptionsSchema.parse({ markdown: "x".repeat(50001) })).toThrow();
    expect(() =>
      RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, title: "t".repeat(201) }),
    ).toThrow();
    expect(() =>
      RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, subtitle: "s".repeat(301) }),
    ).toThrow();
    expect(() =>
      RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, footer: "f".repeat(301) }),
    ).toThrow();
    expect(() =>
      RenderOptionsSchema.parse({ markdown: SAMPLE_TABLE, outputPath: "p".repeat(1025) }),
    ).toThrow();

    // Boundary values at exact max should pass
    expect(() =>
      RenderOptionsSchema.parse({
        markdown: SAMPLE_TABLE,
        title: "t".repeat(200),
        subtitle: "s".repeat(300),
        footer: "f".repeat(300),
        outputPath: "p".repeat(1024),
      }),
    ).not.toThrow();
  });
});
