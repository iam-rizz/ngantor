import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PublicAgent } from "@ngantor/core";
import { describe, expect, it } from "vitest";
import { DESKS, DOOR, SPOTS } from "../scripts/default-office";
import { baseZoom, spotFor, stageHeight, tileAt, walkSteps } from "../src/layout";
import { keyOf, type OfficeMap, parseOfficeMap, type Tile } from "../src/map";

const map = parseOfficeMap(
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

const inList = (list: Tile[], p: Tile) => list.some(([x, y]) => x === p[0] && y === p[1]);

describe("spotFor", () => {
  it("uses the map's desks and spots, which keep the mockup coordinates", () => {
    expect(map.desks).toEqual(DESKS);
    expect(map.spots).toEqual(SPOTS);
    expect(map.door).toEqual(DOOR);
  });

  it("sends desk statuses to own desk, research to a free shelf spot, idle to sofa or coffee", () => {
    for (const status of ["coding", "command", "tool", "message", "waiting", "error"] as const) {
      expect(spotFor(agent({ status, spot: "desk", desk: 3 }), new Set(), map)).toEqual(
        map.desks[3],
      );
    }
    const research = spotFor(agent({ status: "research", spot: "shelf" }), new Set(), map);
    expect(inList(map.spots.shelf, research)).toBe(true);
    const idle = spotFor(agent({ status: "idle", spot: "sofa" }), new Set(), map);
    expect(inList([...map.spots.sofa, ...map.spots.coffee], idle)).toBe(true);
    const meeting = spotFor(agent({ status: "meeting", spot: "meeting" }), new Set(), map);
    expect(inList(map.spots.meeting, meeting)).toBe(true);
    expect(spotFor(agent({ spot: "door" }), new Set(), map)).toEqual(map.door);
  });

  it("a desk-spot agent without a desk goes to a free coffee spot", () => {
    const occupied = new Set([keyOf(map.spots.coffee[0])]);
    const p = spotFor(agent({ parentId: "p", desk: null, spot: "desk" }), occupied, map);
    expect(p).toEqual(map.spots.coffee[1]);
  });

  it("a desk is used even when its tile is marked occupied", () => {
    expect(spotFor(agent({ desk: 1 }), new Set([keyOf(map.desks[1])]), map)).toEqual(map.desks[1]);
  });

  it("two agents never share a non-desk spot while free spots remain", () => {
    for (const [spot, list] of [
      ["shelf", map.spots.shelf],
      ["meeting", map.spots.meeting],
      ["sofa", [...map.spots.sofa, ...map.spots.coffee]],
    ] as const) {
      const occupied = new Set<string>();
      for (let i = 0; i < list.length; i++) {
        const p = spotFor(agent({ id: `a${i}`, spot }), occupied, map);
        expect(occupied.has(keyOf(p))).toBe(false);
        occupied.add(keyOf(p));
      }
      expect(occupied.size).toBe(list.length);
    }
  });

  it("falls back to a listed spot when every spot is taken", () => {
    const occupied = new Set(map.spots.shelf.map(keyOf));
    expect(inList(map.spots.shelf, spotFor(agent({ spot: "shelf" }), occupied, map))).toBe(true);
  });
});

describe("stageHeight", () => {
  it("keeps the 0.1a formula, sized from the map", () => {
    // 24x12 tiles of 16 px: world 384x192; zoom is floor(width / 384), at least 2.
    expect(baseZoom(390, map)).toBe(2);
    expect(stageHeight(390, map)).toBe(384);
    expect(baseZoom(1100, map)).toBe(2);
    expect(baseZoom(1152, map)).toBe(3);
    expect(stageHeight(1152, map)).toBe(576);
    expect(stageHeight(0, map)).toBe(384);
  });

  it("follows the map size", () => {
    const small: OfficeMap = { ...map, w: 10, h: 5 };
    expect(baseZoom(800, small)).toBe(5);
    expect(stageHeight(800, small)).toBe(5 * 16 * 5);
  });
});

describe("tileAt", () => {
  it("rounds a sprite position to the nearest tile", () => {
    expect(tileAt(32, 48, 16)).toEqual([2, 3]);
    expect(tileAt(39.9, 48, 16)).toEqual([2, 3]);
    expect(tileAt(40.1, 55.9, 16)).toEqual([3, 3]);
  });
});

describe("walkSteps", () => {
  const SPEED = 48;

  it("is empty when already standing on the target", () => {
    expect(walkSteps(map, { x: 32, y: 64 }, [2, 4], SPEED)).toEqual([]);
  });

  it("walks one tile per step at the given speed", () => {
    const steps = walkSteps(map, { x: 2 * 16, y: 5 * 16 }, [4, 5], SPEED);
    expect(steps).toEqual([
      { x: 48, y: 80, ms: (16 / SPEED) * 1000 },
      { x: 64, y: 80, ms: (16 / SPEED) * 1000 },
    ]);
  });

  it("first snaps back to the tile the character is on when caught mid-step", () => {
    // 6 px past tile (2,5) towards (3,5), re-routed around the desk below to (1,7).
    const steps = walkSteps(map, { x: 38, y: 80 }, [1, 7], SPEED);
    expect(steps[0]).toEqual({ x: 32, y: 80, ms: (6 / SPEED) * 1000 });
    expect(steps.slice(1).map((s) => [s.x / 16, s.y / 16])).toEqual([
      [1, 5],
      [1, 6],
      [1, 7],
    ]);
  });

  it("never steps on a blocked tile except a blocked final target", () => {
    const from = map.door;
    const targets: Tile[] = [
      ...map.desks,
      ...map.spots.shelf,
      ...map.spots.meeting,
      ...map.spots.sofa,
      ...map.spots.coffee,
    ];
    for (const to of targets) {
      const steps = walkSteps(map, { x: from[0] * 16, y: from[1] * 16 }, to, SPEED);
      expect(steps.length).toBeGreaterThan(0);
      const tiles = steps.map((s) => tileAt(s.x, s.y, 16));
      expect(tiles.at(-1)).toEqual(to);
      for (const t of tiles.slice(0, -1)) expect(map.blocked.has(keyOf(t))).toBe(false);
      // Each step moves exactly one tile orthogonally.
      let prev = from;
      for (const t of tiles) {
        expect(Math.abs(t[0] - prev[0]) + Math.abs(t[1] - prev[1])).toBe(1);
        prev = t;
      }
    }
  });

  it("a sofa seat (blocked) is still reached as the final target", () => {
    const sofa = map.spots.sofa[0];
    expect(map.blocked.has(keyOf(sofa))).toBe(true);
    const steps = walkSteps(map, { x: map.door[0] * 16, y: map.door[1] * 16 }, sofa, SPEED);
    expect(tileAt(steps.at(-1)?.x ?? 0, steps.at(-1)?.y ?? 0, 16)).toEqual(sofa);
  });
});
