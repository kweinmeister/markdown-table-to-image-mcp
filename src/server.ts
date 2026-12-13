import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { generateCacheKey, getCachedImage, setCachedImage } from "./cache.js";
import { getViewportDimensions } from "./dimensions.js";
import { parseMarkdownTable } from "./parser.js";
import { type ImageFormat, RenderOptionsSchema } from "./schemas.js";

const MIME_TYPES: Record<ImageFormat, string> = {
  png: "image/png",
  webp: "image/webp",
  jpeg: "image/jpeg",
};

// Lazy-load the Takumi/React rendering pipeline on first cache-miss tool call
// so idle MCP server instances don't pay the startup memory cost.
let takumiModulePromise: Promise<typeof import("./takumi.js")> | null = null;

function loadTakumi() {
  if (!takumiModulePromise) {
    takumiModulePromise = import("./takumi.js").catch((err) => {
      takumiModulePromise = null;
      throw err;
    });
  }
  return takumiModulePromise;
}

const server = new McpServer({
  name: "markdown-table-to-image-mcp",
  version: "1.0.0",
});

server.registerTool(
  "markdown_table_to_image",
  {
    title: "Markdown Table to Image",
    description:
      "Converts a raw Markdown table string into a beautifully styled, high-DPI publication-ready image card (PNG, WebP, or JPEG). Supports inline formatting, status badges, custom themes, subtitles, and direct file saving.",
    inputSchema: RenderOptionsSchema,
    annotations: {
      title: "Markdown Table to Image",
      idempotentHint: true,
      openWorldHint: false,
      destructiveHint: false,
    },
  },
  async (args) => {
    try {
      const format = args.format ?? "png";

      // 1. Check cache before parsing markdown so cache HITs skip parsing entirely
      const cacheKey = generateCacheKey({
        markdown: args.markdown,
        title: args.title,
        subtitle: args.subtitle,
        footer: args.footer,
        theme: args.theme,
        aspectRatio: args.aspectRatio,
        scale: args.scale,
        customWidth: args.customWidth,
        transparentBackground: args.transparentBackground,
        transparentCanvas: args.transparentCanvas,
        zebraStriping: args.zebraStriping,
        statusBadges: args.statusBadges,
        format,
      });

      let imageBuffer = getCachedImage(cacheKey);
      if (imageBuffer) {
        console.error(
          `[markdown-table-to-image-mcp] Render success (cache HIT): theme=${args.theme ?? "glassmorphism"}, format=${format}, aspect=${args.aspectRatio ?? "auto"}`,
        );
      } else {
        // 2. Parse markdown and lazy-load renderer on cache MISS
        const table = parseMarkdownTable(args.markdown);
        const { renderTableToImage } = await loadTakumi();
        imageBuffer = await renderTableToImage({
          table,
          title: args.title,
          subtitle: args.subtitle,
          footer: args.footer,
          theme: args.theme,
          aspectRatio: args.aspectRatio,
          scale: args.scale,
          customWidth: args.customWidth,
          transparentBackground: args.transparentBackground,
          transparentCanvas: args.transparentCanvas,
          zebraStriping: args.zebraStriping,
          statusBadges: args.statusBadges,
          format,
        });

        // 4. Cache result
        setCachedImage(cacheKey, imageBuffer);

        console.error(
          `[markdown-table-to-image-mcp] Render success (cache MISS): theme=${args.theme ?? "glassmorphism"}, format=${format}, aspect=${args.aspectRatio ?? "auto"}`,
        );
      }

      const imgContent = {
        type: "image" as const,
        data: imageBuffer.toString("base64"),
        mimeType: MIME_TYPES[format],
      };

      // If outputPath is provided, write to disk
      if (args.outputPath) {
        const resolvedPath = path.resolve(args.outputPath);
        fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
        fs.writeFileSync(resolvedPath, imageBuffer);

        const dimensions = getViewportDimensions(
          args.aspectRatio ?? "auto",
          args.customWidth ?? 800,
        );
        const scale = args.scale ?? 2;
        const pixelW = dimensions.width * scale;
        const pixelH = dimensions.height ? dimensions.height * scale : undefined;
        const dimsStr = pixelH ? `${pixelW}x${pixelH}` : `${pixelW}px width (auto height)`;

        return {
          content: [
            {
              type: "text" as const,
              text: `Image successfully saved to ${args.outputPath} (${imageBuffer.length} bytes, ${dimsStr})`,
            },
            imgContent,
          ],
        };
      }

      return {
        content: [imgContent],
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(
        `[markdown-table-to-image-mcp] Error rendering markdown table to image: ${msg}`,
      );
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: `Failed to render markdown table: ${msg}`,
          },
        ],
      };
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
