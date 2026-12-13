import crypto from "node:crypto";
import type { z } from "zod";
import type { RenderOptionsSchema } from "./schemas.js";

export type CacheKeyPayload = Readonly<Omit<z.input<typeof RenderOptionsSchema>, "outputPath">>;

// Maximum number of items and total bytes to hold in cache to prevent memory exhaustion
const MAX_CACHE_SIZE = 100;
export const MAX_CACHE_BYTES = 16 * 1024 * 1024; // 16 MiB

// The in-memory rendering cache
const cacheStore = new Map<string, Buffer>();
let currentCacheBytes = 0;

/**
 * Generates a safe SHA-256 hash string of the rendering parameters to serve as the cache key.
 */
export function generateCacheKey(payload: CacheKeyPayload): string {
  const serialized = JSON.stringify({
    markdown: payload.markdown,
    title: payload.title ?? "",
    subtitle: payload.subtitle ?? "",
    footer: payload.footer ?? "",
    theme: payload.theme ?? "glassmorphism",
    aspectRatio: payload.aspectRatio ?? "auto",
    scale: payload.scale ?? 2,
    customWidth: payload.customWidth ?? 800,
    transparentBackground: payload.transparentBackground ?? false,
    transparentCanvas: payload.transparentCanvas ?? false,
    zebraStriping: payload.zebraStriping ?? true,
    statusBadges: payload.statusBadges ?? true,
    format: payload.format ?? "png",
  });

  return crypto.createHash("sha256").update(serialized).digest("hex");
}

/**
 * Retrieves the cached image buffer if present.
 */
export function getCachedImage(key: string): Buffer | undefined {
  const item = cacheStore.get(key);
  if (item) {
    // Refresh key position (simulating LRU in Map)
    cacheStore.delete(key);
    cacheStore.set(key, item);
    return item;
  }
  return undefined;
}

/**
 * Caches the image buffer, enforcing both item count and total byte limits via LRU eviction.
 */
export function setCachedImage(key: string, value: Buffer): void {
  // Remove existing entry first if updating
  const existing = cacheStore.get(key);
  if (existing) {
    currentCacheBytes -= existing.byteLength;
    cacheStore.delete(key);
  }

  // Do not cache single buffers larger than the entire byte budget
  if (value.byteLength > MAX_CACHE_BYTES) {
    return;
  }

  // Evict oldest items until both item-count and byte-size limits are satisfied
  while (
    cacheStore.size > 0 &&
    (cacheStore.size >= MAX_CACHE_SIZE || currentCacheBytes + value.byteLength > MAX_CACHE_BYTES)
  ) {
    const oldestKey = cacheStore.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestVal = cacheStore.get(oldestKey);
    if (oldestVal) {
      currentCacheBytes -= oldestVal.byteLength;
    }
    cacheStore.delete(oldestKey);
  }

  cacheStore.set(key, value);
  currentCacheBytes += value.byteLength;
}

/**
 * Clears the cache (primarily for testing purposes).
 */
export function clearCache(): void {
  cacheStore.clear();
  currentCacheBytes = 0;
}

/**
 * Returns the current number of items in the cache.
 */
export function getCacheSize(): number {
  return cacheStore.size;
}

/**
 * Returns the total byte size of all buffers currently held in the cache.
 */
export function getCacheBytes(): number {
  return currentCacheBytes;
}
