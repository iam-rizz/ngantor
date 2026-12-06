import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { BLOCKING, DESKS, DOOR, FLOOR_PLAN, SPOTS } from "../scripts/default-office";
import { buildMap } from "../scripts/export-map";

function decode(png: Uint8Array): { width: number; rgba: Uint8Array } {
  const dv = new DataView(png.buffer, png.byteOffset);
  const width = dv.getUint32(16);
  const height = dv.getUint32(20);
  const idat: number[] = [];
  for (let o = 8; o < png.length; ) {
    const len = dv.getUint32(o);
    if (String.fromCharCode(...png.slice(o + 4, o + 8)) === "IDAT") {
      idat.push(...png.slice(o + 8, o + 8 + len));
    }
    o += 12 + len;
  }
  const raw = inflateSync(Uint8Array.from(idat));
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    rgba.set(raw.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
  }
  return { width, rgba };
}

const T = 16;
const W = 24;

describe("buildMap", () => {
  const { json, image, png } = buildMap();
  const layer = (name: string) => json.layers.find((l) => l.name === name);
  const floor = layer("floor")?.data ?? [];
  const objects = layer("spots")?.objects ?? [];
  const tileset = json.tilesets[0];

  it("has Tiled orthogonal 24x12 / 16px geometry", () => {
    expect(json).toMatchObject({ orientation: "orthogonal", width: 24, height: 12, tilewidth: 16 });
    expect(floor).toHaveLength(288);
    expect(tileset).toMatchObject({
      name: "office",
      image: "tileset.png",
      columns: 8,
      firstgid: 1,
    });
  });

  it("tiles are deduplicated losslessly", () => {
    const tilesPerRow = tileset.columns;
    const decoded = decode(png);
    expect(decoded.width).toBe(tilesPerRow * T);
    const tilesetRgba = decoded.rgba;
    for (let i = 0; i < floor.length; i++) {
      const id = floor[i] - 1;
      const tx = i % W;
      const ty = Math.floor(i / W);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          for (let c = 0; c < 4; c++) {
            const a = image[((ty * T + py) * W * T + tx * T + px) * 4 + c];
            const sx = (id % tilesPerRow) * T + px;
            const sy = Math.floor(id / tilesPerRow) * T + py;
            const b = tilesetRgba[(sy * tilesPerRow * T + sx) * 4 + c];
            if (a !== b) throw new Error(`mismatch at tile ${i} px ${px},${py}`);
          }
        }
      }
    }
    expect(tileset.tilecount).toBeLessThan(288);
  });

  it("has 8 desks with index 0..7 at the 0.1a chair tiles", () => {
    const desks = objects.filter((o) => o.type === "desk");
    expect(desks).toHaveLength(8);
    desks.forEach((o, i) => {
      expect(o.point).toBe(true);
      expect(o.properties).toEqual([{ name: "index", type: "int", value: i }]);
      expect([o.x, o.y]).toEqual([DESKS[i][0] * T + 8, DESKS[i][1] * T + 8]);
    });
  });

  it("spot and door objects match default-office", () => {
    for (const kind of ["shelf", "meeting", "sofa", "coffee"] as const) {
      const got = objects.filter((o) => o.type === kind).map((o) => [(o.x - 8) / T, (o.y - 8) / T]);
      expect(got).toEqual(SPOTS[kind]);
    }
    const door = objects.filter((o) => o.type === "door");
    expect(door.map((o) => [(o.x - 8) / T, (o.y - 8) / T])).toEqual([DOOR]);
  });

  it("wall and desk tiles are blocked, floor and door are not", () => {
    const blocked = new Map(
      (tileset.tiles ?? []).map((t) => [
        t.id,
        t.properties.find((p) => p.name === "blocked")?.value,
      ]),
    );
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < W; x++) {
        const ch = FLOOR_PLAN[y][x];
        expect(blocked.get(floor[y * W + x] - 1)).toBe(BLOCKING.includes(ch));
      }
    }
    expect(blocked.get(floor[1 * W + 7] - 1)).toBe(false);
    expect(blocked.get(floor[3 * W + 2] - 1)).toBe(true);
    expect(blocked.get(floor[11 * W + 11] - 1)).toBe(false);
    expect(blocked.get(floor[0] - 1)).toBe(true);
  });

  it("is deterministic", () => {
    const a = buildMap();
    const b = buildMap();
    expect(a.png).toEqual(b.png);
    expect(a.image).toEqual(b.image);
    expect(JSON.stringify(a.json)).toBe(JSON.stringify(b.json));
  });
});
