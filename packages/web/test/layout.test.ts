import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PublicAgent } from "@ngantor/core";
import { describe, expect, it } from "vitest";
import { DESKS, DOOR, MAP, SPOTS, spotFor, spotForMap, TILE } from "../src/layout";
import { parseOfficeMap } from "../src/map";

const officeMap = parseOfficeMap(
  JSON.parse(readFileSync(join(__dirname, "../public/map/office.json"), "utf8")),
);

const agent = (over: Partial<PublicAgent> = {}): PublicAgent => ({
  id: "a",
  parentId: null,
  name: "Claude",
  status: "coding",
  spot: "desk",
  desk: 0,
  since: "2026-12-05T00:00:00.000Z",
  ...over,
});

const key = ([x, y]: [number, number]) => `${x},${y}`;
const inList = (list: [number, number][], p: [number, number]) =>
  list.some(([x, y]) => x === p[0] && y === p[1]);

describe("layout", () => {
  it("has the office dimensions and eight desks inside the map", () => {
    expect(TILE).toBe(16);
    expect(MAP).toEqual({ w: 24, h: 12 });
    expect(DESKS).toHaveLength(8);
    for (const [x, y] of [...DESKS, ...Object.values(SPOTS).flat(), DOOR]) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(MAP.w);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(MAP.h);
    }
    expect(new Set(DESKS.map(key)).size).toBe(8);
  });

  it("keeps the mockup coordinates", () => {
    expect(DESKS.slice(0, 6)).toEqual([
      [2, 4],
      [6, 4],
      [10, 4],
      [2, 7],
      [6, 7],
      [10, 7],
    ]);
    expect(SPOTS.shelf).toEqual([
      [1, 2],
      [2, 2],
      [3, 2],
      [4, 2],
      [5, 2],
      [6, 2],
    ]);
    expect(SPOTS.sofa).toEqual([
      [17, 8],
      [18, 8],
      [19, 8],
    ]);
  });

  it("spotFor sends desk statuses to own desk, research to a free shelf spot, idle to sofa or coffee", () => {
    for (const status of ["coding", "command", "tool", "message", "waiting", "error"] as const) {
      expect(spotFor(agent({ status, spot: "desk", desk: 3 }), new Set())).toEqual(DESKS[3]);
    }
    const research = spotFor(agent({ status: "research", spot: "shelf" }), new Set());
    expect(inList(SPOTS.shelf, research)).toBe(true);
    const idle = spotFor(agent({ status: "idle", spot: "sofa" }), new Set());
    expect(inList([...SPOTS.sofa, ...SPOTS.coffee], idle)).toBe(true);
    const meeting = spotFor(agent({ status: "meeting", spot: "meeting" }), new Set());
    expect(inList(SPOTS.meeting, meeting)).toBe(true);
    expect(spotFor(agent({ spot: "door" }), new Set())).toEqual(DOOR);
  });

  it("a desk-spot agent without a desk goes to a free coffee spot", () => {
    const occupied = new Set([key(SPOTS.coffee[0])]);
    const p = spotFor(agent({ parentId: "p", desk: null, spot: "desk" }), occupied);
    expect(inList(SPOTS.coffee, p)).toBe(true);
    expect(occupied.has(key(p))).toBe(false);
  });

  it("a desk is used even when its tile is marked occupied", () => {
    expect(spotFor(agent({ desk: 1 }), new Set([key(DESKS[1])]))).toEqual(DESKS[1]);
  });

  it("two agents never share a non-desk spot while free spots remain", () => {
    for (const [spot, list] of [
      ["shelf", SPOTS.shelf],
      ["meeting", SPOTS.meeting],
      ["sofa", [...SPOTS.sofa, ...SPOTS.coffee]],
    ] as const) {
      const occupied = new Set<string>();
      for (let i = 0; i < list.length; i++) {
        const p = spotFor(agent({ id: `a${i}`, spot }), occupied);
        expect(occupied.has(key(p))).toBe(false);
        occupied.add(key(p));
      }
      expect(occupied.size).toBe(list.length);
    }
  });

  it("falls back to a listed spot when every spot is taken", () => {
    const occupied = new Set(SPOTS.shelf.map(key));
    expect(inList(SPOTS.shelf, spotFor(agent({ spot: "shelf" }), occupied))).toBe(true);
  });
});

describe("spotForMap", () => {
  it("matches the 0.1a spotFor on the default map", () => {
    for (const spot of ["desk", "shelf", "meeting", "sofa", "door"] as const) {
      for (const occ of [new Set<string>(), new Set([key(SPOTS.shelf[0]), key(SPOTS.sofa[0])])]) {
        const a = agent({ spot, desk: 2 });
        expect(spotForMap(a, occ, officeMap)).toEqual(spotFor(a, occ));
      }
    }
    expect(spotForMap(agent({ desk: null }), new Set([key(SPOTS.coffee[0])]), officeMap)).toEqual(
      SPOTS.coffee[1],
    );
  });
});
