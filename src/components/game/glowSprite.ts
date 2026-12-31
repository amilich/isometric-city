// Shared offscreen radial glow sprite cache.
// Replaces expensive ctx.shadowBlur calls on night navigation lights and headlights
// with fast GPU-friendly drawImage blits.

const glowCache = new Map<string, HTMLCanvasElement>();

function getGlowCanvas(r: number, g: number, b: number): HTMLCanvasElement | null {
  const key = `${r},${g},${b}`;
  const cached = glowCache.get(key);
  if (cached) return cached;
  if (typeof document === 'undefined') return null;

  const size = 64;
  const half = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const gctx = canvas.getContext('2d');
  if (!gctx) return null;

  const gradient = gctx.createRadialGradient(half, half, 0, half, half, half);
  gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.95)`);
  gradient.addColorStop(0.28, `rgba(${r}, ${g}, ${b}, 0.55)`);
  gradient.addColorStop(0.6, `rgba(${r}, ${g}, ${b}, 0.18)`);
  gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
  gctx.fillStyle = gradient;
  gctx.fillRect(0, 0, size, size);

  glowCache.set(key, canvas);
  return canvas;
}

/**
 * Draw a cached radial glow centered at (x, y) with the given radius and RGB color.
 */
export function drawGlowSprite(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  r: number,
  g: number,
  b: number,
  alpha: number = 1
): void {
  const sprite = getGlowCanvas(r, g, b);
  if (!sprite || radius <= 0 || alpha <= 0) return;

  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * alpha;
  ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
  ctx.globalAlpha = prevAlpha;
}
