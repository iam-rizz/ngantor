import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fetchOfficeMap, findPath, MapError, type OfficeMap, parseOfficeMap } from "../src/map";

// biome-ignore lint/suspicious/noExplicitAny: fixtures are mutated freely to build malformed maps
type Json = any;
const raw = (): Json =>
  JSON.parse(readFileSync(join(__dirname, "../public/map/office.json"), "utf8"));
const objectsOf = (m: Json): Json[] => m.layers.find((l: Json) => l.name === "spots").objects;
const key = ([x, y]: [number, number]) => `${x},${y}`;

describe("parseOfficeMap", () => {
  it("parses the default office", () => {
    const map = parseOfficeMap(raw());
    expect(map.w).toBe(24);
    expect(map.h).toBe(12);
    expect(map.tile).toBe(16);
    expect(map.desks).toHaveLength(8);
    expect(map.desks[0]).toEqual([2, 4]);
    expect(map.door).toEqual([11, 11]);
    expect(map.spots.shelf).toHaveLength(6);
    expect(map.spots.sofa).toEqual([
      [17, 8],
      [18, 8],
      [19, 8],
    ]);
    expect(map.blocked.has("0,0")).toBe(true);
    expect(map.blocked.has("17,8")).toBe(true);
    expect(map.blocked.has("2,2")).toBe(false);
    expect(map.blocked.has(key(map.door))).toBe(false);
  });

  it("rejects a map with 7 desks", () => {
    const m = raw();
    const objs = objectsOf(m);
    objs.splice(
      objs.findIndex((o) => o.type === "desk" && o.properties[0].value === 7),
      1,
    );
    expect(() => parseOfficeMap(m)).toThrow(MapError);
    expect(() => parseOfficeMap(m)).toThrow(/desk/);
  });

  it("rejects a duplicate desk index", () => {
    const m = raw();
    const desks = objectsOf(m).filter((o) => o.type === "desk");
    desks[7].properties[0].value = 0;
    expect(() => parseOfficeMap(m)).toThrow(MapError);
    expect(() => parseOfficeMap(m)).toThrow(/index/);
  });

  it("rejects a missing door", () => {
    const m = raw();
    const l = m.layers.find((x: Json) => x.name === "spots");
    l.objects = l.objects.filter((o: Json) => o.type !== "door");
    expect(() => parseOfficeMap(m)).toThrow(MapError);
    expect(() => parseOfficeMap(m)).toThrow(/door/);
  });

  it("rejects a point outside the map", () => {
    const m = raw();
    objectsOf(m)[0].x = 24 * 16 + 8;
    expect(() => parseOfficeMap(m)).toThrow(MapError);
    expect(() => parseOfficeMap(m)).toThrow(/outside/);
  });

  it("rejects non-16px tiles", () => {
    const m = raw();
    m.tilewidth = 32;
    m.tileheight = 32;
    expect(() => parseOfficeMap(m)).toThrow(MapError);
    expect(() => parseOfficeMap(m)).toThrow(/16/);
  });

  it("rejects an empty spot list", () => {
    const m = raw();
    const l = m.layers.find((x: Json) => x.name === "spots");
    l.objects = l.objects.filter((o: Json) => o.type !== "coffee");
    expect(() => parseOfficeMap(m)).toThrow(/coffee/);
  });

  it("throws MapError, never TypeError, on garbage", () => {
    const m1 = raw();
    m1.layers = null;
    const m2 = raw();
    m2.tilesets = [{}];
    const m3 = raw();
    m3.layers.find((l: Json) => l.name === "floor").data = [1, 2, 3];
    const m4 = raw();
    objectsOf(m4)[0] = null;
    const m5 = raw();
    m5.layers.find((l: Json) => l.name === "floor").data[0] = "x";
    const m6 = raw();
    objectsOf(m6)[0].properties = [{ name: "index" }];
    const m7 = raw();
    m7.layers.find((l: Json) => l.name === "floor").data[0] = 9999;
    for (const bad of [null, 5, "x", [], {}, m1, m2, m3, m4, m5, m6, m7]) {
      expect(() => parseOfficeMap(bad)).toThrow(MapError);
    }
  });
});

describe("parseOfficeMap tiled compatibility and hardening", () => {
  const floorOf = (m: Json): Json => m.layers.find((l: Json) => l.name === "floor");

  it("treats a gid without a tiles entry as walkable", () => {
    const m = raw();
    const gid = floorOf(m).data[2 * 24 + 2];
    const ts = m.tilesets[0];
    ts.tiles = ts.tiles.filter((t: Json) => t.id !== gid - ts.firstgid);
    expect(parseOfficeMap(m).blocked.has("2,2")).toBe(false);
  });

  it("rejects a gid beyond tilecount and a bad tilecount", () => {
    const a = raw();
    floorOf(a).data[0] = a.tilesets[0].firstgid + a.tilesets[0].tilecount;
    expect(() => parseOfficeMap(a)).toThrow(/outside the tileset/);
    for (const bad of [0, -1, 1.5, "34", undefined]) {
      const b = raw();
      b.tilesets[0].tilecount = bad;
      expect(() => parseOfficeMap(b)).toThrow(MapError);
    }
  });

  it("places an off-grid point on its tile", () => {
    const m = raw();
    const o = objectsOf(m)[0];
    o.x = 40.7;
    o.y = 72.3;
    expect(parseOfficeMap(m).desks[0]).toEqual([2, 4]);
  });

  it("rejects a door on a blocked tile", () => {
    const m = raw();
    const door = objectsOf(m).find((o: Json) => o.type === "door");
    floorOf(m).data[Math.floor(door.y / 16) * 24 + Math.floor(door.x / 16)] = 1;
    expect(() => parseOfficeMap(m)).toThrow(/door at tile 11,11/);
  });

  it("rejects a desk on a blocked tile", () => {
    const m = raw();
    floorOf(m).data[4 * 24 + 2] = 1;
    expect(() => parseOfficeMap(m)).toThrow(/desk 0 at tile 2,4/);
  });

  const cases: [string, (m: Json) => void][] = [
    ["desk index 8", (m) => (objectsOf(m)[0].properties[0].value = 8)],
    ["desk index -1", (m) => (objectsOf(m)[0].properties[0].value = -1)],
    ["desk index 1.5", (m) => (objectsOf(m)[0].properties[0].value = 1.5)],
    ["non-finite x", (m) => (objectsOf(m)[0].x = null)],
    ["string y", (m) => (objectsOf(m)[0].y = "72")],
    ["negative x", (m) => (objectsOf(m)[0].x = -8)],
    ["negative y", (m) => (objectsOf(m)[0].y = -8)],
    ["negative gid", (m) => (floorOf(m).data[0] = -1)],
    ["fractional width", (m) => (m.width = 24.5)],
    ["isometric", (m) => (m.orientation = "isometric")],
  ];
  it.each(cases)("rejects %s with MapError", (_name, mutate) => {
    const m = raw();
    mutate(m);
    expect(() => parseOfficeMap(m)).toThrow(MapError);
  });
});

describe("findPath", () => {
  const map: OfficeMap = parseOfficeMap(raw());

  it("walks around the meeting table", () => {
    // Opposite sides of the table: the straight line crosses it, so the path must detour.
    const from: [number, number] = [15, 3];
    const to: [number, number] = [20, 3];
    const path = findPath(map, from, to);
    expect(path[path.length - 1]).toEqual(to);
    expect(path.length).toBeGreaterThan(Math.abs(to[0] - from[0]) + Math.abs(to[1] - from[1]));
    let prev = from;
    for (const p of path) {
      expect(Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1])).toBe(1);
      expect(map.blocked.has(key(p))).toBe(false);
      prev = p;
    }
  });

  it("path ends on a sofa tile", () => {
    const sofa = map.spots.sofa[1];
    const path = findPath(map, map.door, sofa);
    expect(path[path.length - 1]).toEqual(sofa);
    expect(map.blocked.has(key(sofa))).toBe(true);
    for (const p of path.slice(0, -1)) expect(map.blocked.has(key(p))).toBe(false);
  });

  it("returns [] for the same tile and [to] when walled off", () => {
    expect(findPath(map, map.door, map.door)).toEqual([]);
    const walled: OfficeMap = { ...map, blocked: new Set(map.blocked) };
    for (const n of ["3,2", "2,1", "2,3", "1,2"]) walled.blocked.add(n);
    expect(findPath(walled, map.door, [2, 2])).toEqual([[2, 2]]);
  });

  it("returns [to] for an out-of-range target", () => {
    expect(findPath(map, map.door, [99, 99])).toEqual([[99, 99]]);
    expect(findPath(map, map.door, [-1, 0])).toEqual([[-1, 0]]);
  });

  it("works from a blocked start tile", () => {
    const from = map.spots.sofa[0];
    const path = findPath(map, from, map.door);
    expect(path[path.length - 1]).toEqual(map.door);
  });

  it("is deterministic", () => {
    expect(findPath(map, map.door, map.desks[7])).toEqual(findPath(map, map.door, map.desks[7]));
  });

  it("every desk and spot is reachable from the door", () => {
    const targets = [...map.desks, ...Object.values(map.spots).flat()];
    for (const t of targets) {
      const path = findPath(map, map.door, t);
      expect(path[path.length - 1]).toEqual(t);
      let prev = map.door;
      for (const p of path) {
        expect(Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1])).toBe(1);
        prev = p;
      }
      for (const p of path.slice(0, -1)) expect(map.blocked.has(key(p))).toBe(false);
    }
  });
});

describe("fetchOfficeMap", () => {
  const respond =
    (body: string, status = 200) =>
    async () =>
      new Response(body, { status });

  it("returns the parsed map and the raw JSON", async () => {
    const text = JSON.stringify(raw());
    const { map, json } = await fetchOfficeMap(respond(text), "/map/office.json");
    expect(map.desks).toHaveLength(8);
    expect(json).toEqual(raw());
  });

  it("asks for the given URL", async () => {
    const seen: string[] = [];
    const text = JSON.stringify(raw());
    await fetchOfficeMap(async (url) => {
      seen.push(String(url));
      return new Response(text);
    }, "/map/office.json");
    expect(seen).toEqual(["/map/office.json"]);
  });

  it("rejects a non-OK response", async () => {
    await expect(fetchOfficeMap(respond("nope", 404), "/m.json")).rejects.toThrow(/404/);
  });

  it("rejects the SPA fallback page served instead of the JSON", async () => {
    await expect(
      fetchOfficeMap(respond("<!doctype html><html></html>"), "/m.json"),
    ).rejects.toThrow();
  });

  it("rejects JSON that is not a valid office map", async () => {
    await expect(fetchOfficeMap(respond("{}"), "/m.json")).rejects.toBeInstanceOf(MapError);
  });

  it("rejects when the request itself fails", async () => {
    const fail = async () => {
      throw new TypeError("network down");
    };
    await expect(fetchOfficeMap(fail, "/m.json")).rejects.toThrow("network down");
  });
});
