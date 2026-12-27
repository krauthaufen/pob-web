/**
 * Loads sprite atlas metadata and creates PixiJS 8 textures for tree nodes.
 *
 * Atlas JSON format (from convert-sprites.mjs):
 * { sheet: "filename.png", cellW, cellH, sprites: { "Name": { x, y, w, h } } }
 */
import { Texture, Rectangle, Assets } from "pixi.js";

export interface SpriteAtlas {
  sheet: string;
  cellW: number;
  cellH: number;
  sprites: Record<string, { x: number; y: number; w: number; h: number }>;
}

const BASE = "/data/sprites/";
const textureCache = new Map<string, Texture>();
const atlasCache = new Map<string, SpriteAtlas>();

export async function loadAtlas(name: string): Promise<SpriteAtlas | null> {
  if (atlasCache.has(name)) return atlasCache.get(name)!;
  try {
    const resp = await fetch(`${BASE}${name}.json`);
    if (!resp.ok) return null;
    const atlas: SpriteAtlas = await resp.json();
    atlasCache.set(name, atlas);
    await Assets.load(`${BASE}${atlas.sheet}`);
    return atlas;
  } catch {
    return null;
  }
}

export function getSpriteTexture(atlas: SpriteAtlas, spriteName: string): Texture | null {
  const cacheKey = `${atlas.sheet}:${spriteName}`;
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const info = atlas.sprites[spriteName];
  if (!info) return null;

  const baseUrl = `${BASE}${atlas.sheet}`;
  const baseTex = Texture.from(baseUrl);
  if (!baseTex.source) return null;

  const tex = new Texture({
    source: baseTex.source,
    frame: new Rectangle(info.x, info.y, info.w, info.h),
  });
  textureCache.set(cacheKey, tex);
  return tex;
}

/** Loads the atlases for rendering the tree: `_tree-sheets.json` (from convert-sprites.mjs) names
 *  the sheets with frames, icons and jewels, whose cell sizes change with the game's patches. */
export async function loadTreeAtlases(): Promise<Record<string, SpriteAtlas>> {
  const resp = await fetch(`${BASE}_tree-sheets.json`);
  const sheets: string[] = resp.ok ? await resp.json() : [];
  const names = [
    ...sheets,
    // Tree background (290KB; PoB has none since the 1.0 tree, this is the 0.x one)
    "background_1024_1024_BC7",
    // Ascendancy backgrounds (downsampled)
    "ascendancy-background_1000_1000_BC7",
    "ascendancy-background_250_250_BC7",
  ];

  const results = await Promise.all(names.map(loadAtlas));
  const atlases: Record<string, SpriteAtlas> = {};
  for (let i = 0; i < names.length; i++) {
    if (results[i]) atlases[names[i]!] = results[i]!;
  }
  return atlases;
}

/** The sprite of that name, from whichever sheet of a kind (the start of its file name) has it. */
function findSprite(atlases: Record<string, SpriteAtlas>, kind: string, name: string): Texture | null {
  for (const [sheet, atlas] of Object.entries(atlases)) {
    if (sheet.startsWith(kind) && atlas.sprites[name]) return getSpriteTexture(atlas, name);
  }
  return null;
}

export type NodeType = "normal" | "notable" | "keystone" | "jewel" | "mastery" | "classStart" | "ascendancyStart";

/** Get frame texture for a node */
export function getFrameTexture(
  atlases: Record<string, SpriteAtlas>,
  nodeType: NodeType,
  allocated: boolean,
): Texture | null {
  const frame = (on: string, off: string) => findSprite(atlases, "group-background_", allocated ? on : off);
  switch (nodeType) {
    case "normal": return frame("PSSkillFrameActive", "PSSkillFrame");
    case "notable": return frame("NotableFrameAllocated", "NotableFrameUnallocated");
    case "keystone": return frame("KeystoneFrameAllocated", "KeystoneFrameUnallocated");
    case "jewel": return frame("JewelFrameAllocated", "JewelFrameUnallocated");
    default: return null;
  }
}

/** Get ascendancy node frame texture using per-node overlay names */
export function getAscFrameTexture(
  atlases: Record<string, SpriteAtlas>,
  overlay: { alloc: string; path: string; unalloc: string },
  allocated: boolean,
): Texture | null {
  return findSprite(atlases, "group-background_", allocated ? overlay.alloc : overlay.unalloc);
}

/** Get jewel socket texture by jewel name from the jewel-sockets atlas.
 *  Tries exact item name first, then baseName (e.g. "Ruby", "Diamond"). */
export function getJewelTexture(
  atlases: Record<string, SpriteAtlas>,
  jewelName: string,
  baseName?: string,
): Texture | null {
  // Exact item name first (unique jewels like "Controlled Metamorphosis"), then the base type
  return findSprite(atlases, "jewel-sockets_", jewelName) ?? (baseName ? findSprite(atlases, "jewel-sockets_", baseName) : null);
}

/** Get skill icon texture for a node (single atlas for both states, dimmed via node alpha) */
export function getIconTexture(
  atlases: Record<string, SpriteAtlas>,
  iconPath: string,
  _allocated: boolean,
): Texture | null {
  if (!iconPath) return null;

  return findSprite(atlases, "skills_", iconPath);
}
