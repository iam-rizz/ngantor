// Browser-safe drawing primitives shared by the Phaser sprites and the Tiled map exporter.
// Self-made pixel art (see CREDITS.md); no Phaser or node imports here.

export const TILE = 16;

export type Pose = "front0" | "front1" | "back";
export type Icon = "dots" | "book" | "term" | "talk" | "mail" | "gear" | "bang" | "zz" | "hand";
export type Rect = (
  x: number,
  y: number,
  w: number,
  h: number,
  color: number,
  alpha?: number,
) => void;

const BOOKS = [0xc0392b, 0x2e86c1, 0xd4ac0d, 0x239b56, 0x884ea0, 0xca6f1e, 0x5d6d7e];

export function drawTile(R: Rect, x: number, y: number, plan: readonly string[]): void {
  const ch = plan[y][x];
  const px = x * TILE;
  const py = y * TILE;
  const T = TILE;
  const meetingRug = x >= 15 && x <= 20 && y >= 2 && y <= 5;
  const loungeRug = x >= 16 && x <= 20 && y >= 7 && y <= 9;
  if (meetingRug || loungeRug) {
    R(px, py, T, T, meetingRug ? 0x5f8a73 : 0xb0654f);
    R(px, py, T, 1, 0xffffff, 0.08);
  } else {
    R(px, py, T, T, (x + y) % 2 ? 0xc99d66 : 0xc49761);
    R(px, py + 7, T, 1, 0xb0844f);
    R(px + (y % 2 ? 4 : 11), py, 1, 7, 0xb0844f);
    R(px + (y % 2 ? 10 : 2), py + 8, 1, 8, 0xb0844f);
  }
  const row = plan[y];
  switch (ch) {
    case "#":
      R(px, py, T, T, y === 0 ? 0x4b5263 : 0x3a404e);
      if (y !== plan.length - 1) R(px, py, T, 3, 0x5d6577);
      break;
    case "W":
      R(px, py, T, T, 0x4b5263);
      R(px + 2, py + 3, 12, 10, 0x9fd3e6);
      R(px + 2, py + 3, 12, 3, 0xc9ecf5);
      R(px + 7, py + 3, 2, 10, 0x4b5263);
      break;
    case "E":
      R(px, py, T, T, 0x3a404e);
      R(px + 1, py, 14, T, 0x7a4b2a);
      R(px + 3, py + 2, 10, 12, 0x8d5a34);
      R(px + 11, py + 8, 2, 2, 0xe8c46a);
      break;
    case "B": {
      const i = x - 1;
      R(px, py, T, T, 0x6b4429);
      R(px, py, T, 2, 0x7d5232);
      for (let s = 0; s < 3; s++) {
        R(px + 1, py + 3 + s * 4, 14, 1, 0x4e2f1b);
        for (let b = 0; b < 4; b++) {
          R(
            px + 1 + b * 3 + (s % 2),
            py + s * 4 + 1,
            2,
            3,
            BOOKS[(i * 5 + s * 3 + b) % BOOKS.length],
          );
        }
      }
      break;
    }
    case "K":
      R(px, py + 2, T, 14, 0xcfd5db);
      R(px, py + 2, T, 3, 0xeef1f4);
      R(px + 2, py + 9, 5, 1, 0x9aa3ab);
      R(px + 9, py + 9, 5, 1, 0x9aa3ab);
      break;
    case "C":
      R(px, py + 2, T, 14, 0xcfd5db);
      R(px + 3, py, 10, 12, 0x2b2b2b);
      R(px + 5, py + 3, 6, 3, 0x555555);
      R(px + 10, py + 8, 2, 2, 0xff4d4d);
      R(px + 5, py + 9, 4, 3, 0xf4f4f4);
      break;
    case "P":
      R(px + 4, py + 10, 8, 6, 0xa0522d);
      R(px + 4, py + 10, 8, 2, 0xb8653a);
      R(px + 3, py + 2, 10, 8, 0x3f8f4f);
      R(px + 5, py, 6, 4, 0x4fa95f);
      R(px + 2, py + 5, 3, 3, 0x2f7a3f);
      R(px + 11, py + 4, 3, 3, 0x2f7a3f);
      break;
    case "T": {
      const top = plan[y - 1]?.[x] !== "T";
      R(px, py, T, T, 0x9c6b45);
      if (top) R(px, py, T, 2, 0xb07b52);
      else R(px, py + 14, T, 2, 0x7a5134);
      break;
    }
    case "S": {
      const left = row[x - 1] !== "S";
      const right = row[x + 1] !== "S";
      R(px, py + 2, T, 12, 0x3f6e8c);
      R(px, py + 2, T, 4, 0x2f5a75);
      R(px + 1, py + 7, 14, 5, 0x4d86a8);
      if (left) R(px, py + 2, 2, 12, 0x2f5a75);
      if (right) R(px + 14, py + 2, 2, 12, 0x2f5a75);
      break;
    }
    case "d": {
      const left = row[x - 1] !== "d";
      R(px, py + 3, T, 10, 0x8a5a3b);
      R(px, py + 3, T, 2, 0xa06d49);
      R(px, py + 13, T, 2, 0x6d4529);
      if (left) {
        R(px + 3, py - 2, 10, 8, 0x23262e);
        R(px + 7, py + 6, 2, 1, 0x23262e);
      } else {
        R(px + 3, py + 5, 9, 3, 0xd9d9d9);
        R(px + 4, py + 6, 7, 1, 0xb5b5b5);
      }
      break;
    }
  }
}

export function drawPerson(R: Rect, shirt: number, pose: Pose, sub: boolean): void {
  const o = sub ? 2 : 0;
  const skin = 0xf1c7a0;
  const hair = sub ? 0x5a3e2b : 0x3b2a20;
  const step = pose === "front1" ? 1 : 0;
  R(4, 14, 8, 2, 0x000000, 0.25);
  R(5 + o / 2, 11 + step, 2, 3 - step, 0x2d2f3a);
  R(9 - o / 2, 11 + (1 - step), 2, 3 - (1 - step), 0x2d2f3a);
  R(4 + o / 2, 7 + o / 2, 8 - o, 5 - o / 2, shirt);
  R(4 + o / 2, 7 + o / 2, 8 - o, 1, 0xffffff, 0.2);
  R(3 + o / 2, 8 + o / 2, 1, 3, skin);
  R(12 - o / 2, 8 + o / 2, 1, 3, skin);
  R(5 + o / 2, 1 + o, 6 - o, 6 - o / 2, skin);
  if (pose === "back") {
    R(5 + o / 2, 1 + o, 6 - o, 5 - o / 2, hair);
  } else {
    R(5 + o / 2, 1 + o, 6 - o, 2, hair);
    R(6 + o / 2, 4 + o, 1, 1, 0x222222);
    R(9 - o / 2, 4 + o, 1, 1, 0x222222);
  }
  if (sub) {
    R(11, 8, 3, 4, 0xe9e2d0);
    R(11, 8, 3, 1, 0x8a8d94);
  }
}

const INK = 0x17181c;

export function drawIcon(R: Rect, icon: Icon): void {
  R(0, 0, 10, 8, 0xffffff);
  R(0, 8, 2, 2, 0xffffff);
  R(0, 0, 10, 1, 0xe9e9e9);
  switch (icon) {
    case "dots":
      for (let k = 0; k < 3; k++) R(2 + k * 2, 4, 1, 1, INK);
      break;
    case "book":
      R(2, 2, 3, 5, 0x2e86c1);
      R(5, 2, 3, 5, 0x3d97d4);
      R(5, 2, 1, 5, 0x1d5f8c);
      break;
    case "term":
      R(2, 2, 1, 1, INK);
      R(3, 3, 1, 1, INK);
      R(2, 4, 1, 1, INK);
      R(5, 5, 3, 1, INK);
      break;
    case "talk":
      R(2, 2, 6, 3, 0x1f8f8f);
      R(3, 5, 1, 1, 0x1f8f8f);
      break;
    case "mail":
      R(2, 2, 7, 5, 0xd08a12);
      R(3, 3, 1, 1, 0xffffff);
      R(4, 4, 3, 1, 0xffffff);
      R(7, 3, 1, 1, 0xffffff);
      break;
    case "gear":
      R(3, 2, 4, 5, 0x4b5563);
      R(2, 3, 6, 3, 0x4b5563);
      R(4, 4, 2, 1, 0xffffff);
      break;
    case "bang":
      R(4, 1, 2, 4, 0xd63c3c);
      R(4, 6, 2, 1, 0xd63c3c);
      break;
    case "zz":
      R(2, 2, 3, 1, 0x8a8d94);
      R(4, 3, 1, 1, 0x8a8d94);
      R(3, 4, 1, 1, 0x8a8d94);
      R(2, 5, 3, 1, 0x8a8d94);
      R(6, 4, 2, 1, 0xb5b7bc);
      R(7, 5, 1, 1, 0xb5b7bc);
      break;
    case "hand":
      R(0, 0, 10, 8, 0xf08c2e);
      R(0, 8, 2, 2, 0xf08c2e);
      R(3, 1, 1, 3, 0xffffff);
      R(4, 1, 1, 3, 0xffffff);
      R(5, 1, 1, 3, 0xffffff);
      R(6, 2, 1, 3, 0xffffff);
      R(3, 4, 4, 3, 0xffffff);
      break;
  }
}
