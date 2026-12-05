import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findPath, MapError, type OfficeMap, parseOfficeMap } from "../src/map";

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

describe("findPath", () => {
  const map: OfficeMap = parseOfficeMap(raw());

  it("walks around the meeting table", () => {
    const path = findPath(map, map.door, map.spots.meeting[0]);
    expect(path.length).toBeGreaterThan(0);
    expect(path[path.length - 1]).toEqual(map.spots.meeting[0]);
    let prev = map.door;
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
