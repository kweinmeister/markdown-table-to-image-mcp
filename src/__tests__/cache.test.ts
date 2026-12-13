import { beforeEach, describe, expect, it } from "vitest";
import {
  clearCache,
  generateCacheKey,
  getCacheBytes,
  getCachedImage,
  getCacheSize,
  MAX_CACHE_BYTES,
  setCachedImage,
} from "../cache.js";
import type { TableTheme } from "../schemas.js";

describe("Memory Rendering Cache", () => {
  beforeEach(() => {
    clearCache();
  });

  it("should cache and retrieve image buffers successfully", () => {
    const payload = {
      markdown: "| A |\n| --- |\n| B |",
      theme: "glassmorphism" as TableTheme,
    };
    const key = generateCacheKey(payload);
    const buffer = Buffer.from("fake-png-bytes");

    setCachedImage(key, buffer);
    const cached = getCachedImage(key);

    expect(cached).toBeDefined();
    expect(cached?.toString()).toBe("fake-png-bytes");
    expect(getCacheSize()).toBe(1);
  });

  it("differentiates cache keys by new styling options and formats", () => {
    const base = { markdown: "| A |\n| --- |\n| B |" };
    const keyDefault = generateCacheKey(base);
    const keySubtitle = generateCacheKey({ ...base, subtitle: "Sub" });
    const keyFooter = generateCacheKey({ ...base, footer: "Foot" });
    const keyWebp = generateCacheKey({ ...base, format: "webp" });
    const keyZebraOff = generateCacheKey({ ...base, zebraStriping: false });
    const keyBadgeOff = generateCacheKey({ ...base, statusBadges: false });
    const keyTransCanvas = generateCacheKey({ ...base, transparentCanvas: true });

    const keys = new Set([
      keyDefault,
      keySubtitle,
      keyFooter,
      keyWebp,
      keyZebraOff,
      keyBadgeOff,
      keyTransCanvas,
    ]);

    expect(keys.size).toBe(7);
  });

  it("evicts oldest entry when MAX_CACHE_SIZE is reached", () => {
    // Set cache up to MAX_CACHE_SIZE (100 items)
    const buffers = Array.from({ length: 101 }, (_, i) => Buffer.from(`png-bytes-${i}`));
    const keys = Array.from({ length: 101 }, (_, i) =>
      generateCacheKey({
        markdown: `table-${i}`,
        theme: "glassmorphism" as TableTheme,
      }),
    );

    // Insert 100 items
    for (let i = 0; i < 100; i++) {
      setCachedImage(keys[i], buffers[i]);
    }
    expect(getCacheSize()).toBe(100);

    // The very first inserted item (index 0) should be in cache
    expect(getCachedImage(keys[0])).toBeDefined();

    // Insert 101st item. Since cache size limit is 100, this must trigger eviction.
    clearCache();

    for (let i = 0; i < 100; i++) {
      setCachedImage(keys[i], buffers[i]);
    }
    // key[0] is the oldest.
    // Now insert key[100] to trigger eviction
    setCachedImage(keys[100], buffers[100]);

    expect(getCacheSize()).toBe(100);
    // The oldest (key[0]) should be evicted!
    expect(getCachedImage(keys[0])).toBeUndefined();
    // The others should remain
    expect(getCachedImage(keys[1])).toBeDefined();
    expect(getCachedImage(keys[100])).toBeDefined();
  });

  it("refreshes key position on cache hit", () => {
    const keyA = generateCacheKey({ markdown: "A" });
    const keyB = generateCacheKey({ markdown: "B" });
    const bufferA = Buffer.from("A");
    const bufferB = Buffer.from("B");

    setCachedImage(keyA, bufferA);
    setCachedImage(keyB, bufferB);

    // Hit A to refresh its position to "newest"
    const hitA = getCachedImage(keyA);
    expect(hitA).toBeDefined();

    clearCache();

    const keys = Array.from({ length: 101 }, (_, i) => generateCacheKey({ markdown: `t-${i}` }));
    const bufs = Array.from({ length: 101 }, (_, i) => Buffer.from(`b-${i}`));

    // Load 100 items (keys 0 to 99)
    for (let i = 0; i < 100; i++) {
      setCachedImage(keys[i], bufs[i]);
    }

    // key[0] is the oldest. Let's hit key[0] to refresh it.
    getCachedImage(keys[0]);

    // Now key[1] is the oldest!
    // Insert the 101st item (keys[100]) which triggers eviction.
    setCachedImage(keys[100], bufs[100]);

    // Expect key[1] to be evicted, but key[0] to still exist in cache!
    expect(getCachedImage(keys[1])).toBeUndefined();
    expect(getCachedImage(keys[0])).toBeDefined();
  });

  it("setCachedImage on existing key updates without growing size", () => {
    const key = generateCacheKey({ markdown: "A" });
    const buffer1 = Buffer.from("first");
    const buffer2 = Buffer.from("second");

    setCachedImage(key, buffer1);
    expect(getCacheSize()).toBe(1);
    expect(getCachedImage(key)?.toString()).toBe("first");

    setCachedImage(key, buffer2);
    expect(getCacheSize()).toBe(1); // size should still be 1
    expect(getCachedImage(key)?.toString()).toBe("second"); // value is updated
    expect(getCacheBytes()).toBe(buffer2.byteLength);
  });

  it("evicts oldest entries when MAX_CACHE_BYTES is exceeded", () => {
    const chunkSize = Math.floor(MAX_CACHE_BYTES / 3) + 1;
    const key1 = generateCacheKey({ markdown: "big-1" });
    const key2 = generateCacheKey({ markdown: "big-2" });
    const key3 = generateCacheKey({ markdown: "big-3" });

    setCachedImage(key1, Buffer.alloc(chunkSize));
    setCachedImage(key2, Buffer.alloc(chunkSize));
    expect(getCacheSize()).toBe(2);
    expect(getCacheBytes()).toBe(chunkSize * 2);

    // Adding a 3rd buffer pushes total over MAX_CACHE_BYTES, evicting key1
    setCachedImage(key3, Buffer.alloc(chunkSize));
    expect(getCacheSize()).toBe(2);
    expect(getCacheBytes()).toBe(chunkSize * 2);
    expect(getCachedImage(key1)).toBeUndefined();
    expect(getCachedImage(key2)).toBeDefined();
    expect(getCachedImage(key3)).toBeDefined();
  });

  it("skips caching single buffers larger than MAX_CACHE_BYTES without evicting existing entries", () => {
    const smallKey = generateCacheKey({ markdown: "small" });
    const smallBuf = Buffer.from("keep-me");
    setCachedImage(smallKey, smallBuf);

    const hugeKey = generateCacheKey({ markdown: "huge" });
    setCachedImage(hugeKey, Buffer.alloc(MAX_CACHE_BYTES + 1));

    expect(getCachedImage(hugeKey)).toBeUndefined();
    expect(getCachedImage(smallKey)).toBeDefined();
    expect(getCacheSize()).toBe(1);
    expect(getCacheBytes()).toBe(smallBuf.byteLength);

    // Exact boundary (MAX_CACHE_BYTES) should still be admitted
    const exactKey = generateCacheKey({ markdown: "exact-max" });
    setCachedImage(exactKey, Buffer.alloc(MAX_CACHE_BYTES));
    expect(getCachedImage(exactKey)).toBeDefined();
    expect(getCacheSize()).toBe(1);
    expect(getCacheBytes()).toBe(MAX_CACHE_BYTES);
  });
});
