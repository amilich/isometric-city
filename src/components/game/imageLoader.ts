// ============================================================================
// IMAGE LOADING UTILITIES
// ============================================================================
// Handles loading and caching of sprite images with optional background filtering
// and WebP optimization for faster loading on slow connections.

// Background color to filter from sprite sheets
const BACKGROUND_COLOR = { r: 255, g: 0, b: 0 };
// Color distance threshold - pixels within this distance will be made transparent
const COLOR_THRESHOLD = 155; // Adjust this value to be more/less aggressive

// Image cache for unfiltered images (water, airplanes, etc.)
const imageCache = new Map<string, HTMLImageElement>();

// Direct canvas cache for background-filtered sprite sheets (skips slow PNG re-encode/decode)
const spriteCanvasCache = new Map<string, HTMLCanvasElement>();

// In-flight promise deduplication to avoid double-downloading or double-filtering
const inFlightImages = new Map<string, Promise<HTMLImageElement>>();
const inFlightSprites = new Map<string, Promise<HTMLImageElement | HTMLCanvasElement>>();

// Track WebP support (detected once on first use)
let webpSupported: boolean | null = null;
let webpCheckPromise: Promise<boolean> | null = null;

// Event emitter for image loading progress (to trigger re-renders)
type ImageLoadCallback = () => void;
const imageLoadCallbacks = new Set<ImageLoadCallback>();

/**
 * Check if the browser supports WebP format
 * Uses a small test image to detect support
 */
async function checkWebPSupport(): Promise<boolean> {
  if (webpSupported !== null) {
    return webpSupported;
  }
  if (webpCheckPromise) {
    return webpCheckPromise;
  }
  
  webpCheckPromise = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      webpSupported = img.width > 0 && img.height > 0;
      resolve(webpSupported);
    };
    img.onerror = () => {
      webpSupported = false;
      resolve(false);
    };
    // Tiny 1x1 WebP image
    img.src = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=';
  });
  return webpCheckPromise;
}

/**
 * Get the WebP path for a PNG image
 */
function getWebPPath(src: string): string | null {
  if (src.endsWith('.png')) {
    return src.replace(/\.png$/, '.webp');
  }
  return null;
}

/**
 * Register a callback to be notified when images are loaded
 * @returns Cleanup function to unregister the callback
 */
export function onImageLoaded(callback: ImageLoadCallback): () => void {
  imageLoadCallbacks.add(callback);
  return () => { imageLoadCallbacks.delete(callback); };
}

/**
 * Notify all registered callbacks that an image has loaded
 */
function notifyImageLoaded() {
  imageLoadCallbacks.forEach(cb => cb());
}

/**
 * Load an image directly without WebP optimization
 * @param src The image source path
 * @returns Promise resolving to the loaded image
 */
function loadImageDirect(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      imageCache.set(src, img);
      notifyImageLoaded();
      resolve(img);
    };
    img.onerror = reject;
    img.src = src;
  });
}

/**
 * Load an image from a source URL, preferring WebP if available
 * @param src The image source path (PNG)
 * @returns Promise resolving to the loaded image
 */
export async function loadImage(src: string): Promise<HTMLImageElement> {
  // Return cached image if available
  const cached = imageCache.get(src);
  if (cached) {
    return cached;
  }

  // Deduplicate concurrent requests for the same URL
  const existing = inFlightImages.get(src);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    // Check if we should try WebP
    const webpPath = getWebPPath(src);
    if (webpPath) {
      const supportsWebP = await checkWebPSupport();

      if (supportsWebP) {
        // Try loading WebP first
        try {
          const img = await loadImageDirect(webpPath);
          // Also cache under the PNG path for future lookups
          imageCache.set(src, img);
          return img;
        } catch {
          // WebP failed (file might not exist), fall back to PNG
          console.debug(`WebP not available for ${src}, using PNG`);
        }
      }
    }

    // Load PNG directly
    return loadImageDirect(src);
  })().finally(() => {
    inFlightImages.delete(src);
  });

  inFlightImages.set(src, promise);
  return promise;
}

/**
 * Filters colors close to the background color from an image, making them transparent
 * @param img The source image to process
 * @param threshold Maximum color distance to consider as background (default: COLOR_THRESHOLD)
 * @returns A new HTMLImageElement with filtered colors made transparent
 */
/**
 * Filters colors close to the background color from an image into an offscreen canvas.
 * Returns the HTMLCanvasElement directly (no slow PNG re-encode or re-decode).
 */
export function filterBackgroundColorToCanvas(
  img: HTMLImageElement,
  threshold: number = COLOR_THRESHOLD
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;

  // Fast integer squared-distance comparison (avoids millions of Math.sqrt/Math.pow calls)
  const bgR = BACKGROUND_COLOR.r;
  const bgG = BACKGROUND_COLOR.g;
  const bgB = BACKGROUND_COLOR.b;
  const thresholdSq = threshold * threshold;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue; // Already transparent
    const dr = data[i] - bgR;
    const dg = data[i + 1] - bgG;
    const db = data[i + 2] - bgB;
    if (dr * dr + dg * dg + db * db <= thresholdSq) {
      data[i + 3] = 0; // Set alpha to 0 (transparent)
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

export function filterBackgroundColor(img: HTMLImageElement, threshold: number = COLOR_THRESHOLD): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    try {
      const canvas = filterBackgroundColorToCanvas(img, threshold);
      const finalizeFromSrc = (src: string, revokeUrl?: string) => {
        const filteredImg = new Image();
        filteredImg.onload = () => {
          if (revokeUrl) URL.revokeObjectURL(revokeUrl);
          resolve(filteredImg);
        };
        filteredImg.onerror = () => {
          if (revokeUrl) URL.revokeObjectURL(revokeUrl);
          reject(new Error('Failed to create filtered image'));
        };
        filteredImg.src = src;
      };

      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob((blob) => {
          if (blob) {
            const url = URL.createObjectURL(blob);
            finalizeFromSrc(url, url);
          } else {
            finalizeFromSrc(canvas.toDataURL());
          }
        }, 'image/png');
      } else {
        finalizeFromSrc(canvas.toDataURL());
      }
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * Loads an image and applies background color filtering if it's a sprite sheet.
 * When applyFilter is true, caches the filtered HTMLCanvasElement directly so
 * buildings appear immediately without waiting for slow PNG re-encoding.
 */
export function loadSpriteImage(
  src: string,
  applyFilter: boolean = true
): Promise<HTMLImageElement | HTMLCanvasElement> {
  const cacheKey = applyFilter ? `${src}_filtered` : src;
  if (applyFilter) {
    const cachedCanvas = spriteCanvasCache.get(cacheKey);
    if (cachedCanvas) return Promise.resolve(cachedCanvas);
  } else {
    const cachedImg = imageCache.get(cacheKey);
    if (cachedImg) return Promise.resolve(cachedImg);
  }

  // Deduplicate concurrent sprite sheet loads & filtering
  const existing = inFlightSprites.get(cacheKey);
  if (existing) {
    return existing;
  }

  const promise = loadImage(src)
    .then((img) => {
      if (applyFilter) {
        const filteredCanvas = filterBackgroundColorToCanvas(img);
        spriteCanvasCache.set(cacheKey, filteredCanvas);
        notifyImageLoaded();
        return filteredCanvas;
      }
      return img;
    })
    .finally(() => {
      inFlightSprites.delete(cacheKey);
    });

  inFlightSprites.set(cacheKey, promise);
  return promise;
}

/**
 * Check if an image is cached
 * @param src The image source path
 * @param filtered Whether to check for the filtered version
 */
export function isImageCached(src: string, filtered: boolean = false): boolean {
  const cacheKey = filtered ? `${src}_filtered` : src;
  return filtered ? spriteCanvasCache.has(cacheKey) || imageCache.has(cacheKey) : imageCache.has(cacheKey);
}

/**
 * Get a cached image if available (unfiltered HTMLImageElement)
 */
export function getCachedImage(src: string, filtered: boolean = false): HTMLImageElement | undefined {
  const cacheKey = filtered ? `${src}_filtered` : src;
  return imageCache.get(cacheKey);
}

/**
 * Get a cached sprite sheet (prefers direct filtered HTMLCanvasElement for instant rendering)
 */
export function getCachedSprite(src: string): HTMLCanvasElement | HTMLImageElement | undefined {
  return spriteCanvasCache.get(`${src}_filtered`) || imageCache.get(`${src}_filtered`) || imageCache.get(src);
}

/**
 * Clear the image cache
 */
export function clearImageCache(): void {
  imageCache.clear();
  spriteCanvasCache.clear();
}
