import { useEffect } from 'react';
import { Tile, BuildingType } from '@/types/game';
import { TILE_WIDTH, TILE_HEIGHT, WorldRenderState } from './types';
import {
  NON_LIT_BUILDING_TYPES,
  RESIDENTIAL_BUILDING_TYPES,
  COMMERCIAL_BUILDING_TYPES,
} from './constants';
import { gridToScreen } from './utils';

// ============================================================================
// CACHED GLOW SPRITES (avoids creating hundreds of RadialGradients per frame)
// ============================================================================

const glowSpriteCache = new Map<string, HTMLCanvasElement>();

function getGlowSprite(
  key: string,
  size: number,
  stops: ReadonlyArray<[number, string]>
): HTMLCanvasElement | null {
  const cached = glowSpriteCache.get(key);
  if (cached) return cached;

  if (typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const gctx = canvas.getContext('2d');
  if (!gctx) return null;

  const half = size / 2;
  const gradient = gctx.createRadialGradient(half, half, 0, half, half, half);
  for (const [offset, color] of stops) {
    gradient.addColorStop(offset, color);
  }
  gctx.fillStyle = gradient;
  gctx.fillRect(0, 0, size, size);

  glowSpriteCache.set(key, canvas);
  return canvas;
}

const WHITE_CUTOUT_ROAD_STOPS: ReadonlyArray<[number, string]> = [
  [0, 'rgba(255, 255, 255, 0.75)'],
  [0.4, 'rgba(255, 255, 255, 0.4)'],
  [1, 'rgba(255, 255, 255, 0)'],
];

const WHITE_CUTOUT_WINDOW_STOPS: ReadonlyArray<[number, string]> = [
  [0, 'rgba(255, 255, 255, 1)'],
  [0.5, 'rgba(255, 255, 255, 0.4)'],
  [1, 'rgba(255, 255, 255, 0)'],
];

const WHITE_CUTOUT_GROUND_STOPS: ReadonlyArray<[number, string]> = [
  [0, 'rgba(255, 255, 255, 1)'],
  [1, 'rgba(255, 255, 255, 0)'],
];

const ROAD_WARM_GLOW_STOPS: ReadonlyArray<[number, string]> = [
  [0, 'rgba(255, 214, 138, 0.34)'],
  [0.5, 'rgba(255, 190, 96, 0.16)'],
  [1, 'rgba(255, 175, 80, 0)'],
];

const SPECIAL_GLOW_CONFIG: Record<string, { radius: number; stops: ReadonlyArray<[number, string]> }> = {
  hospital: {
    radius: 26,
    stops: [
      [0, 'rgba(255, 80, 80, 0.55)'],
      [0.5, 'rgba(255, 80, 80, 0.25)'],
      [1, 'rgba(255, 80, 80, 0)'],
    ],
  },
  fire_station: {
    radius: 23,
    stops: [
      [0, 'rgba(255, 110, 50, 0.55)'],
      [0.5, 'rgba(255, 110, 50, 0.25)'],
      [1, 'rgba(255, 110, 50, 0)'],
    ],
  },
  police_station: {
    radius: 23,
    stops: [
      [0, 'rgba(65, 148, 255, 0.55)'],
      [0.5, 'rgba(65, 148, 255, 0.25)'],
      [1, 'rgba(65, 148, 255, 0)'],
    ],
  },
  power_plant: {
    radius: 32,
    stops: [
      [0, 'rgba(255, 205, 58, 0.55)'],
      [0.5, 'rgba(255, 205, 58, 0.25)'],
      [1, 'rgba(255, 205, 58, 0)'],
    ],
  },
};

// ============================================================================
// LIGHTING UTILITY FUNCTIONS
// ============================================================================

/**
 * Calculate darkness level based on hour of day (0-23)
 * Dawn: 5-7, Day: 7-18, Dusk: 18-20, Night: 20-5
 * @returns Value from 0 (full daylight) to 1 (full night)
 */
export function getDarkness(hour: number): number {
  if (hour >= 7 && hour < 18) return 0; // Full daylight
  if (hour >= 5 && hour < 7) return 1 - (hour - 5) / 2; // Dawn transition
  if (hour >= 18 && hour < 20) return (hour - 18) / 2; // Dusk transition
  return 1; // Night
}

/**
 * Get ambient color based on time of day
 * Features a smooth warm golden-hour tint during dawn (5-7) and dusk (18-20)
 * Returns RGB values for the ambient lighting overlay
 */
export function getAmbientColor(hour: number): { r: number; g: number; b: number } {
  if (hour >= 7 && hour < 18) return { r: 255, g: 255, b: 255 };
  if (hour >= 5 && hour < 7) {
    // Dawn: cool night blue -> warm golden-rose sunrise
    const t = (hour - 5) / 2;
    const smooth = t * t * (3 - 2 * t);
    return {
      r: Math.round(22 + 118 * smooth),
      g: Math.round(30 + 52 * smooth),
      b: Math.round(62 + 18 * smooth),
    };
  }
  if (hour >= 18 && hour < 20) {
    // Dusk: warm golden sunset -> deep twilight blue
    const t = (hour - 18) / 2;
    const smooth = t * t * (3 - 2 * t);
    return {
      r: Math.round(145 - 125 * smooth),
      g: Math.round(78 - 48 * smooth),
      b: Math.round(65 - 5 * smooth),
    };
  }
  return { r: 18, g: 28, b: 58 }; // Deep night blue
}

/**
 * Deterministic pseudo-random function for consistent window lighting patterns
 * @param seed - Base seed (typically derived from tile position)
 * @param n - Additional variation factor
 * @returns Value between 0 and 1
 */
export function pseudoRandom(seed: number, n: number): number {
  const s = Math.sin(seed + n * 12.9898) * 43758.5453;
  return s - Math.floor(s);
}

// ============================================================================
// TYPES
// ============================================================================

export interface LightCutout {
  x: number;
  y: number;
  type: 'road' | 'building';
  buildingType?: string;
  seed?: number;
}

export interface ColoredGlow {
  x: number;
  y: number;
  type: string;
}

export interface LightingSystemConfig {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  worldStateRef: React.MutableRefObject<WorldRenderState>;
  visualHour: number;
  offset: { x: number; y: number };
  zoom: number;
  canvasWidth: number;
  canvasHeight: number;
  isMobile: boolean;
  isPanningRef: React.MutableRefObject<boolean>;
  isPinchZoomingRef: React.MutableRefObject<boolean>;
  /** Ref to track desktop wheel zooming state */
  isWheelZoomingRef: React.MutableRefObject<boolean>;
  /** Boolean state value to trigger re-render when panning stops */
  isPanning: boolean;
  /** Boolean state value to trigger re-render when wheel zooming stops */
  isWheelZooming: boolean;
}

// ============================================================================
// LIGHT COLLECTION
// ============================================================================

/**
 * Collect light sources from visible tiles
 * Returns arrays of light cutouts (for darkness removal) and colored glows (for atmospheric effects)
 */
export function collectLightSources(
  grid: Tile[][],
  gridSize: number,
  visibleMinSum: number,
  visibleMaxSum: number,
  viewLeft: number,
  viewRight: number,
  viewTop: number,
  viewBottom: number,
  isMobile: boolean
): { lightCutouts: LightCutout[]; coloredGlows: ColoredGlow[] } {
  const lightCutouts: LightCutout[] = [];
  const coloredGlows: ColoredGlow[] = [];
  
  // PERF: On mobile, sample fewer lights to reduce gradient count
  const roadSampleRate = isMobile ? 3 : 1; // Every 3rd road on mobile
  let roadCounter = 0;
  
  // PERF: Only iterate through diagonal bands that intersect the visible viewport
  for (let sum = visibleMinSum; sum <= visibleMaxSum; sum++) {
    for (let x = Math.max(0, sum - gridSize + 1); x <= Math.min(sum, gridSize - 1); x++) {
      const y = sum - x;
      if (y < 0 || y >= gridSize) continue;
      
      const { screenX, screenY } = gridToScreen(x, y, 0, 0);
      
      // Viewport culling for horizontal bounds
      if (screenX + TILE_WIDTH < viewLeft || screenX > viewRight ||
          screenY + TILE_HEIGHT * 3 < viewTop || screenY > viewBottom) {
        continue;
      }
      
      const tile = grid[y][x];
      const buildingType = tile.building.type;
      
      if (buildingType === 'road' || buildingType === 'bridge') {
        roadCounter++;
        // PERF: On mobile, only include every Nth road light
        if (roadCounter % roadSampleRate === 0) {
          lightCutouts.push({ x, y, type: 'road' });
          if (!isMobile) {
            coloredGlows.push({ x, y, type: 'road' });
          }
        }
      } else if (!NON_LIT_BUILDING_TYPES.has(buildingType) && tile.building.powered) {
        lightCutouts.push({ x, y, type: 'building', buildingType, seed: x * 1000 + y });
        
        // Check for special colored glows (skip on mobile for performance)
        if (!isMobile && (buildingType === 'hospital' || buildingType === 'fire_station' || 
            buildingType === 'police_station' || buildingType === 'power_plant')) {
          coloredGlows.push({ x, y, type: buildingType });
        }
      }
    }
  }
  
  return { lightCutouts, coloredGlows };
}

// ============================================================================
// RENDERING FUNCTIONS
// ============================================================================

/**
 * Draw light cutouts to remove darkness around light sources
 * Uses cached offscreen radial glow sprites for high performance
 */
export function drawLightCutouts(
  ctx: CanvasRenderingContext2D,
  lightCutouts: LightCutout[],
  lightIntensity: number,
  isMobile: boolean
): void {
  const roadSprite = getGlowSprite('cutout_road', 64, WHITE_CUTOUT_ROAD_STOPS);
  const windowSprite = getGlowSprite('cutout_window', 32, WHITE_CUTOUT_WINDOW_STOPS);
  const groundSprite = getGlowSprite('cutout_ground', 64, WHITE_CUTOUT_GROUND_STOPS);

  if (!roadSprite || !windowSprite || !groundSprite) return;

  const prevAlpha = ctx.globalAlpha;

  for (const light of lightCutouts) {
    const { screenX, screenY } = gridToScreen(light.x, light.y, 0, 0);
    const tileCenterX = screenX + TILE_WIDTH / 2;
    const tileCenterY = screenY + TILE_HEIGHT / 2;

    if (light.type === 'road') {
      const lightRadius = 28;
      ctx.globalAlpha = lightIntensity;
      ctx.drawImage(
        roadSprite,
        tileCenterX - lightRadius,
        tileCenterY - lightRadius,
        lightRadius * 2,
        lightRadius * 2
      );
    } else if (light.type === 'building' && light.buildingType && light.seed !== undefined) {
      const buildingType = light.buildingType;
      const isResidential = RESIDENTIAL_BUILDING_TYPES.has(buildingType);
      const isCommercial = COMMERCIAL_BUILDING_TYPES.has(buildingType);
      const glowStrength = isCommercial ? 0.9 : isResidential ? 0.65 : 0.75;

      // PERF: On mobile, skip individual window lights - just use ground glow
      if (!isMobile) {
        let numWindows = 2;
        if (buildingType.includes('medium') || buildingType.includes('low')) numWindows = 3;
        if (buildingType.includes('high') || buildingType === 'mall') numWindows = 5;
        if (buildingType === 'mansion' || buildingType === 'office_high') numWindows = 4;

        const windowRadius = 12.5;
        const buildingHeight = -18;
        ctx.globalAlpha = glowStrength * lightIntensity;

        for (let i = 0; i < numWindows; i++) {
          const isLit = pseudoRandom(light.seed, i) < (isResidential ? 0.55 : 0.75);
          if (!isLit) continue;

          const wx = tileCenterX + (pseudoRandom(light.seed, i + 10) - 0.5) * 22;
          const wy = tileCenterY + buildingHeight + (pseudoRandom(light.seed, i + 20) - 0.5) * 16;

          ctx.drawImage(
            windowSprite,
            wx - windowRadius,
            wy - windowRadius,
            windowRadius * 2,
            windowRadius * 2
          );
        }
      }

      // Ground glow (squashed vertically to match isometric diamond)
      const groundGlowRadiusX = isMobile ? TILE_WIDTH * 0.5 : TILE_WIDTH * 0.6;
      const groundGlowRadiusY = TILE_HEIGHT / 2.5;
      const groundGlowAlpha = isMobile ? 0.4 : 0.28;
      ctx.globalAlpha = groundGlowAlpha * lightIntensity;
      ctx.drawImage(
        groundSprite,
        tileCenterX - groundGlowRadiusX,
        tileCenterY + TILE_HEIGHT / 4 - groundGlowRadiusY,
        groundGlowRadiusX * 2,
        groundGlowRadiusY * 2
      );
    }
  }

  ctx.globalAlpha = prevAlpha;
}

/**
 * Draw colored glows for special buildings (hospitals, fire stations, etc.)
 * Uses cached offscreen radial glow sprites for high performance
 */
export function drawColoredGlows(
  ctx: CanvasRenderingContext2D,
  coloredGlows: ColoredGlow[],
  lightIntensity: number
): void {
  const roadGlowSprite = getGlowSprite('glow_road', 48, ROAD_WARM_GLOW_STOPS);
  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = lightIntensity;

  for (const glow of coloredGlows) {
    const { screenX, screenY } = gridToScreen(glow.x, glow.y, 0, 0);
    const tileCenterX = screenX + TILE_WIDTH / 2;
    const tileCenterY = screenY + TILE_HEIGHT / 2;

    if (glow.type === 'road') {
      if (!roadGlowSprite) continue;
      const r = 21;
      ctx.drawImage(roadGlowSprite, tileCenterX - r, tileCenterY - r, r * 2, r * 2);
    } else {
      const cfg = SPECIAL_GLOW_CONFIG[glow.type];
      if (!cfg) continue;
      const sprite = getGlowSprite(`glow_${glow.type}`, 64, cfg.stops);
      if (!sprite) continue;
      const r = cfg.radius;
      ctx.drawImage(sprite, tileCenterX - r, tileCenterY - 15 - r, r * 2, r * 2);
    }
  }

  ctx.globalAlpha = prevAlpha;
}

// ============================================================================
// MAIN HOOK
// ============================================================================

/**
 * Hook for rendering day/night lighting effects
 * Renders darkness overlay with light cutouts for buildings and roads
 */
export function useLightingSystem(config: LightingSystemConfig): void {
  const {
    canvasRef,
    worldStateRef,
    visualHour,
    offset,
    zoom,
    canvasWidth,
    canvasHeight,
    isMobile,
    isPanningRef,
    isPinchZoomingRef,
    isWheelZoomingRef,
    isPanning,
    isWheelZooming,
  } = config;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    
    // PERF: Hide lighting during panning/zooming for better performance
    // This prevents ugly light sampling artifacts and improves pan smoothness
    // On desktop, also hide during wheel zoom (isWheelZoomingRef)
    if (isPanningRef.current || isPinchZoomingRef.current || isWheelZoomingRef.current) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    
    const dpr = window.devicePixelRatio || 1;
    const darkness = getDarkness(visualHour);
    
    // Clear canvas first
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    
    // If it's full daylight, just clear and return (early exit)
    if (darkness <= 0.01) return;
    
    const ambient = getAmbientColor(visualHour);
    
    // Apply darkness overlay
    const alpha = darkness * 0.6;
    ctx.fillStyle = `rgba(${ambient.r}, ${ambient.g}, ${ambient.b}, ${alpha})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    
    // Calculate viewport bounds once
    const viewWidth = canvas.width / (dpr * zoom);
    const viewHeight = canvas.height / (dpr * zoom);
    const viewLeft = -offset.x / zoom - TILE_WIDTH * 2;
    const viewTop = -offset.y / zoom - TILE_HEIGHT * 4;
    const viewRight = viewWidth - offset.x / zoom + TILE_WIDTH * 2;
    const viewBottom = viewHeight - offset.y / zoom + TILE_HEIGHT * 4;
    
    // PERF: Pre-compute visible diagonal range to skip entire rows of tiles
    // PERF: Read grid/gridSize from ref to avoid triggering re-render on every simulation tick
    const currentGrid = worldStateRef.current.grid;
    const currentGridSize = worldStateRef.current.gridSize;
    const visibleMinSum = Math.max(0, Math.floor((viewTop - TILE_HEIGHT * 6) * 2 / TILE_HEIGHT));
    const visibleMaxSum = Math.min(currentGridSize * 2 - 2, Math.ceil((viewBottom + TILE_HEIGHT) * 2 / TILE_HEIGHT));
    
    const lightIntensity = Math.min(1, darkness * 1.3);
    
    // Collect light sources in a single pass through visible tiles
    const { lightCutouts, coloredGlows } = collectLightSources(
      currentGrid,
      currentGridSize,
      visibleMinSum,
      visibleMaxSum,
      viewLeft,
      viewRight,
      viewTop,
      viewBottom,
      isMobile
    );
    
    // Draw light cutouts (destination-out)
    ctx.globalCompositeOperation = 'destination-out';
    ctx.save();
    ctx.scale(dpr * zoom, dpr * zoom);
    ctx.translate(offset.x / zoom, offset.y / zoom);
    
    drawLightCutouts(ctx, lightCutouts, lightIntensity, isMobile);
    
    ctx.restore();
    
    // Draw colored glows (source-over)
    ctx.globalCompositeOperation = 'source-over';
    ctx.save();
    ctx.scale(dpr * zoom, dpr * zoom);
    ctx.translate(offset.x / zoom, offset.y / zoom);
    
    drawColoredGlows(ctx, coloredGlows, lightIntensity);
    
    ctx.restore();
    ctx.globalCompositeOperation = 'source-over';
    
  // PERF: Use worldStateRef instead of grid/gridSize in deps to avoid re-running on every simulation tick
  // Lighting only needs to update when visualHour changes or viewport moves, not every time grid state changes
  // Note: isPanning/isWheelZooming (boolean states) are in deps so the effect re-runs when panning/zooming stops; refs alone don't trigger re-renders
  }, [canvasRef, worldStateRef, visualHour, offset, zoom, canvasWidth, canvasHeight, isMobile, isPanningRef, isPinchZoomingRef, isWheelZoomingRef, isPanning, isWheelZooming]);
}
