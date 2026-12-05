export type Tile = [number, number];
export type SpotList = "shelf" | "meeting" | "sofa" | "coffee";

export const DESK_COUNT = 8;
const TILE_PX = 16;
const MAX_DIMENSION = 256;
const SPOT_LISTS: readonly SpotList[] = ["shelf", "meeting", "sofa", "coffee"];

export interface OfficeMap {
  w: number;
  h: number;
  tile: number;
  desks: Tile[];
  spots: Record<SpotList, Tile[]>;
  door: Tile;
  blocked: Set<string>;
}

export class MapError extends Error {
  constructor(message: string) {
    super(`office map: ${message}`);
    this.name = "MapError";
  }
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const keyOf = ([x, y]: Tile): string => `${x},${y}`;

function property(obj: Obj, name: string): unknown {
  if (obj.properties === undefined) return undefined;
  if (!Array.isArray(obj.properties)) throw new MapError("properties must be a list");
  for (const p of obj.properties) {
    if (!isObj(p)) throw new MapError("a property is not an object");
    if (p.name === name) return p.value;
  }
  return undefined;
}

function layerOf(layers: unknown[], name: string, type: string): Obj {
  const found = layers.find((l) => isObj(l) && l.name === name);
  if (!isObj(found)) throw new MapError(`missing layer "${name}"`);
  if (found.type !== type) throw new MapError(`layer "${name}" must be of type ${type}`);
  return found;
}

function readBlocked(tileset: Obj): Map<number, boolean> {
  const out = new Map<number, boolean>();
  if (!Array.isArray(tileset.tiles)) throw new MapError("tileset has no tiles list");
  for (const t of tileset.tiles) {
    if (!isObj(t) || !isInt(t.id)) throw new MapError("tileset tile without an integer id");
    const blocked = property(t, "blocked");
    if (blocked !== undefined && typeof blocked !== "boolean") {
      throw new MapError(`tile ${t.id}: "blocked" must be a boolean`);
    }
    out.set(t.id, blocked === true);
  }
  return out;
}

export function parseOfficeMap(json: unknown): OfficeMap {
  if (!isObj(json)) throw new MapError("not a JSON object");
  if (json.orientation !== "orthogonal") throw new MapError("map must be orthogonal");
  if (json.tilewidth !== TILE_PX || json.tileheight !== TILE_PX) {
    throw new MapError(`tiles must be ${TILE_PX}x${TILE_PX} px`);
  }
  const { width: w, height: h } = json;
  if (!isInt(w) || !isInt(h) || w < 1 || h < 1 || w > MAX_DIMENSION || h > MAX_DIMENSION) {
    throw new MapError("width and height must be integers between 1 and 256");
  }
  if (!Array.isArray(json.layers)) throw new MapError("layers must be a list");
  if (!Array.isArray(json.tilesets) || json.tilesets.length !== 1) {
    throw new MapError("exactly one tileset is required");
  }
  const tileset = json.tilesets[0];
  if (!isObj(tileset) || !isInt(tileset.firstgid) || tileset.firstgid < 1) {
    throw new MapError("tileset needs an integer firstgid >= 1");
  }
  const firstgid = tileset.firstgid;
  const { tilecount } = tileset;
  if (!isInt(tilecount) || tilecount < 1)
    throw new MapError("tileset tilecount must be a positive integer");
  const blockedById = readBlocked(tileset);

  const floor = layerOf(json.layers, "floor", "tilelayer");
  if (!Array.isArray(floor.data) || floor.data.length !== w * h) {
    throw new MapError(`layer "floor" must hold ${w * h} tiles`);
  }
  const blocked = new Set<string>();
  floor.data.forEach((gid: unknown, i: number) => {
    if (!isInt(gid) || gid < 0) throw new MapError(`floor tile ${i} is not a valid gid`);
    if (gid === 0) return;
    const id = gid - firstgid;
    if (id < 0 || id >= tilecount)
      throw new MapError(`floor tile ${i} uses gid ${gid} outside the tileset`);
    // Tiled omits tiles without properties from `tiles`, so a missing entry means walkable.
    if (blockedById.get(id) === true) blocked.add(keyOf([i % w, Math.floor(i / w)]));
  });

  const spotsLayer = layerOf(json.layers, "spots", "objectgroup");
  if (!Array.isArray(spotsLayer.objects)) throw new MapError(`layer "spots" has no objects`);

  const deskByIndex = new Map<number, Tile>();
  const spots: Record<SpotList, Tile[]> = { shelf: [], meeting: [], sofa: [], coffee: [] };
  const doors: Tile[] = [];

  for (const o of spotsLayer.objects) {
    if (!isObj(o)) throw new MapError("a spot is not an object");
    if (!isNum(o.x) || !isNum(o.y)) throw new MapError("a spot needs finite numeric x/y");
    const tx = Math.floor(o.x / TILE_PX);
    const ty = Math.floor(o.y / TILE_PX);
    if (o.x < 0 || o.y < 0 || tx >= w || ty >= h) {
      throw new MapError(`spot "${String(o.type)}" at (${o.x}, ${o.y}) is outside the map`);
    }
    const tile: Tile = [tx, ty];
    switch (o.type) {
      case "desk": {
        const index = property(o, "index");
        if (!isInt(index) || index < 0 || index >= DESK_COUNT) {
          throw new MapError(`desk index must be an integer from 0 to ${DESK_COUNT - 1}`);
        }
        if (deskByIndex.has(index)) throw new MapError(`duplicate desk index ${index}`);
        deskByIndex.set(index, tile);
        break;
      }
      case "door":
        doors.push(tile);
        break;
      case "shelf":
      case "meeting":
      case "sofa":
      case "coffee":
        spots[o.type].push(tile);
        break;
      default:
        break;
    }
  }

  const desks: Tile[] = [];
  for (let i = 0; i < DESK_COUNT; i++) {
    const d = deskByIndex.get(i);
    if (!d) throw new MapError(`missing desk with index ${i} (need ${DESK_COUNT} desks)`);
    desks.push(d);
  }
  if (doors.length !== 1) throw new MapError(`exactly one door is required, found ${doors.length}`);
  for (const kind of SPOT_LISTS) {
    if (spots[kind].length === 0) throw new MapError(`no "${kind}" spots`);
  }

  desks.forEach((d, i) => {
    if (blocked.has(keyOf(d)))
      throw new MapError(`desk ${i} at tile ${keyOf(d)} is on a blocked tile`);
  });
  if (blocked.has(keyOf(doors[0]))) {
    throw new MapError(`door at tile ${keyOf(doors[0])} is on a blocked tile`);
  }

  return { w, h, tile: TILE_PX, desks, spots, door: doors[0], blocked };
}

// Fetches and validates the map; any network, HTTP, JSON or map error rejects.
export async function fetchOfficeMap(
  fetchFn: (url: string) => Promise<Response>,
  url: string,
): Promise<{ map: OfficeMap; json: unknown }> {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const json: unknown = await res.json();
  return { map: parseOfficeMap(json), json };
}

const STEPS: readonly Tile[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

// Only `to` may be blocked (sofa seats); every other tile on the path must be walkable.
export function findPath(map: OfficeMap, from: Tile, to: Tile): Tile[] {
  const fromKey = keyOf(from);
  const toKey = keyOf(to);
  if (fromKey === toKey) return [];
  const prev = new Map<string, Tile>();
  const seen = new Set<string>([fromKey]);
  let queue: Tile[] = [from];
  while (queue.length > 0) {
    const next: Tile[] = [];
    for (const cur of queue) {
      for (const [dx, dy] of STEPS) {
        const n: Tile = [cur[0] + dx, cur[1] + dy];
        const k = keyOf(n);
        if (n[0] < 0 || n[1] < 0 || n[0] >= map.w || n[1] >= map.h || seen.has(k)) continue;
        if (k !== toKey && map.blocked.has(k)) continue;
        seen.add(k);
        prev.set(k, cur);
        if (k === toKey) {
          const path: Tile[] = [];
          let step: Tile | undefined = n;
          while (step && keyOf(step) !== fromKey) {
            path.push(step);
            step = prev.get(keyOf(step));
          }
          return path.reverse();
        }
        next.push(n);
      }
    }
    queue = next;
  }
  return [to];
}
