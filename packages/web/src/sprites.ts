import type Phaser from "phaser";
import { drawIcon, drawPerson, type Icon, type Pose, type Rect, TILE } from "./art";

export type { Icon, Pose };
// Character, screen and icon textures are drawn with Graphics (primitives live in art.ts); the office
// itself comes from the self-made Tiled map in public/map. No third-party art (see CREDITS.md).

export const SHIRTS = [
  0xe07a4f, 0xc95b8a, 0x5b8bd6, 0x7a9e3f, 0xd4a72c, 0x8e6cc4, 0x3fa7a0, 0xb5543c,
] as const;
const MAX_SHIRT_SLOTS = 8;
// Slots are fixed at the maximum so the Variant type stays static; a shorter palette wraps around.
export const VARIANTS = [
  ...Array.from({ length: MAX_SHIRT_SLOTS }, (_, i) => `s${i}` as const),
  "sub",
  "guest",
] as const;
export type Variant = (typeof VARIANTS)[number];

let palette: readonly number[] = SHIRTS;
export const setShirtPalette = (colors: readonly number[]): void => {
  if (colors.length > 0) palette = colors.slice(0, MAX_SHIRT_SLOTS);
};
export const shirtPalette = (): readonly number[] => palette;

// The selection marker follows the theme accent; like the palette it must be set before textures are baked.
let select = 0xe4572e;
export const setSelectColor = (color: number): void => {
  select = color;
};
export const selectColor = (): number => select;

export const personKey = (v: Variant, pose: Pose) => `p-${v}-${pose}`;
export const iconKey = (i: Icon) => `b-${i}`;
export const SELECT_KEY = "select";
export const SCREEN_KEYS = {
  off: "screen-off",
  on: "screen-on",
  err: "screen-err",
  errDim: "screen-err2",
};
export const SCREEN_SIZE = { w: 8, h: 5 } as const;

function painter(g: Phaser.GameObjects.Graphics): Rect {
  return (x, y, w, h, color, alpha = 1) => {
    g.fillStyle(color, alpha);
    g.fillRect(x, y, w, h);
  };
}

// Monitor glass of the desk whose chair is at `chair`; the screen sprite is laid over it.
export const screenPos = ([x, y]: [number, number]): [number, number] => [
  x * TILE + 4,
  (y - 1) * TILE - 1,
];

export const ICONS: Icon[] = ["dots", "book", "term", "talk", "mail", "gear", "bang", "zz", "hand"];

export function registerTextures(scene: Phaser.Scene): void {
  const g = scene.make.graphics({}, false);
  const R = painter(g);
  const bake = (key: string, w: number, h: number, draw: () => void) => {
    g.clear();
    draw();
    g.generateTexture(key, w, h);
  };

  const { w, h } = SCREEN_SIZE;
  bake(SCREEN_KEYS.off, w, h, () => R(0, 0, w, h, 0x3a3f4b));
  bake(SCREEN_KEYS.on, w, h, () => {
    R(0, 0, w, h, 0x6fd3a0);
    R(1, 1, 4, 1, 0x1f5a3e);
    R(1, 3, 3, 1, 0x1f5a3e);
  });
  bake(SCREEN_KEYS.err, w, h, () => R(0, 0, w, h, 0xff6b6b));
  bake(SCREEN_KEYS.errDim, w, h, () => R(0, 0, w, h, 0x7a1f1f));
  bake(SELECT_KEY, 12, 3, () => R(0, 0, 12, 3, select));

  VARIANTS.forEach((v, i) => {
    const shirt = v === "sub" ? 0x1f8f8f : v === "guest" ? 0x8a8d94 : palette[i % palette.length];
    for (const pose of ["front0", "front1", "back"] as const) {
      bake(personKey(v, pose), TILE, TILE, () => drawPerson(R, shirt, pose, v === "sub"));
    }
  });

  for (const icon of ICONS) bake(iconKey(icon), 10, 10, () => drawIcon(R, icon));
  g.destroy();
}
