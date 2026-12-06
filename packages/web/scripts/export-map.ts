import { mkdirSync, writeFileSync } from "node:fs";
import { drawTile, TILE } from "../src/art";
import { BLOCKING, DESKS, DOOR, FLOOR_PLAN, SPOTS } from "./default-office";
import { encodePng, rgbaPainter } from "./png";

const COLUMNS = 8;
const SPOT_KINDS = ["shelf", "meeting", "sofa", "coffee"] as const;

interface TiledProperty {
  name: string;
  type: "bool" | "int";
  value: boolean | number;
}
interface TiledObject {
  id: number;
  name: string;
  type: string;
  x: number;
  y: number;
  point: true;
  properties?: TiledProperty[];
}
export interface TiledMap {
  type: "map";
  version: string;
  tiledversion: string;
  orientation: "orthogonal";
  renderorder: "right-down";
  infinite: false;
  width: number;
  height: number;
  tilewidth: number;
  tileheight: number;
  nextlayerid: number;
  nextobjectid: number;
  tilesets: {
    firstgid: number;
    name: string;
    image: string;
    imagewidth: number;
    imageheight: number;
    tilewidth: number;
    tileheight: number;
    tilecount: number;
    columns: number;
    tiles: { id: number; properties: TiledProperty[] }[];
  }[];
  layers: {
    id: number;
    name: string;
    type: "tilelayer" | "objectgroup";
    visible: true;
    opacity: 1;
    x: 0;
    y: 0;
    width?: number;
    height?: number;
    data?: number[];
    draworder?: "topdown";
    objects?: TiledObject[];
  }[];
}

export function buildMap(): { json: TiledMap; png: Uint8Array; image: Uint8Array } {
  const mapW = FLOOR_PLAN[0].length;
  const mapH = FLOOR_PLAN.length;
  const image = new Uint8Array(mapW * TILE * mapH * TILE * 4);
  const R = rgbaPainter(image, mapW * TILE);
  for (let y = 0; y < mapH; y++) {
    for (let x = 0; x < mapW; x++) drawTile(R, x, y, FLOOR_PLAN);
  }

  const tiles: Uint8Array[] = [];
  const blockedOf: boolean[] = [];
  const byContent = new Map<string, number>();
  const data: number[] = [];
  for (let ty = 0; ty < mapH; ty++) {
    for (let tx = 0; tx < mapW; tx++) {
      const tile = new Uint8Array(TILE * TILE * 4);
      for (let py = 0; py < TILE; py++) {
        const from = ((ty * TILE + py) * mapW * TILE + tx * TILE) * 4;
        tile.set(image.subarray(from, from + TILE * 4), py * TILE * 4);
      }
      const blocked = BLOCKING.includes(FLOOR_PLAN[ty][tx]);
      const key = Buffer.from(tile).toString("base64");
      let id = byContent.get(key);
      if (id === undefined) {
        id = tiles.length;
        byContent.set(key, id);
        tiles.push(tile);
        blockedOf.push(blocked);
      } else if (blockedOf[id] !== blocked) {
        throw new Error(`identical tiles at ${tx},${ty} disagree on "blocked"`);
      }
      data.push(id + 1);
    }
  }

  const rows = Math.ceil(tiles.length / COLUMNS);
  const sheetW = COLUMNS * TILE;
  const sheetH = rows * TILE;
  const sheet = new Uint8Array(sheetW * sheetH * 4);
  tiles.forEach((tile, id) => {
    const ox = (id % COLUMNS) * TILE;
    const oy = Math.floor(id / COLUMNS) * TILE;
    for (let py = 0; py < TILE; py++) {
      sheet.set(tile.subarray(py * TILE * 4, (py + 1) * TILE * 4), ((oy + py) * sheetW + ox) * 4);
    }
  });

  let nextId = 1;
  const point = ([x, y]: [number, number], type: string, properties?: TiledProperty[]) => {
    const obj: TiledObject = {
      id: nextId++,
      name: "",
      type,
      x: x * TILE + TILE / 2,
      y: y * TILE + TILE / 2,
      point: true,
    };
    if (properties) obj.properties = properties;
    return obj;
  };
  const objects: TiledObject[] = [
    ...DESKS.map((t, index) => point(t, "desk", [{ name: "index", type: "int", value: index }])),
    ...SPOT_KINDS.flatMap((kind) => SPOTS[kind].map((t) => point(t, kind))),
    point(DOOR, "door"),
  ];

  const json: TiledMap = {
    type: "map",
    version: "1.10",
    tiledversion: "1.10.2",
    orientation: "orthogonal",
    renderorder: "right-down",
    infinite: false,
    width: mapW,
    height: mapH,
    tilewidth: TILE,
    tileheight: TILE,
    nextlayerid: 3,
    nextobjectid: nextId,
    tilesets: [
      {
        firstgid: 1,
        name: "office",
        image: "tileset.png",
        imagewidth: sheetW,
        imageheight: sheetH,
        tilewidth: TILE,
        tileheight: TILE,
        tilecount: tiles.length,
        columns: COLUMNS,
        tiles: blockedOf.map((blocked, id) => ({
          id,
          properties: [{ name: "blocked", type: "bool", value: blocked }],
        })),
      },
    ],
    layers: [
      {
        id: 1,
        name: "floor",
        type: "tilelayer",
        visible: true,
        opacity: 1,
        x: 0,
        y: 0,
        width: mapW,
        height: mapH,
        data,
      },
      {
        id: 2,
        name: "spots",
        type: "objectgroup",
        visible: true,
        opacity: 1,
        x: 0,
        y: 0,
        draworder: "topdown",
        objects,
      },
    ],
  };
  return { json, png: encodePng(sheetW, sheetH, sheet), image };
}

export function main(): void {
  const dir = new URL("../public/map/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  const { json, png } = buildMap();
  writeFileSync(new URL("office.json", dir), `${JSON.stringify(json, null, 2)}\n`);
  writeFileSync(new URL("tileset.png", dir), png);
  console.log(`wrote ${json.tilesets[0].tilecount} tiles to public/map/`);
}

// Only under Bun: Vitest and Vite importing this module must not write files.
if ((import.meta as { main?: boolean }).main) main();
