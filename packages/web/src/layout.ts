import type { PublicAgent } from "@ngantor/core";
import { findPath, keyOf, type OfficeMap, type Tile } from "./map";

function firstFree(list: Tile[], occupied: Set<string>): Tile {
  return list.find((t) => !occupied.has(keyOf(t))) ?? list[0];
}

// `occupied` holds the targets of every other agent, so the caller must leave this agent's own target out.
export function spotFor(agent: PublicAgent, occupied: Set<string>, map: OfficeMap): Tile {
  switch (agent.spot) {
    case "desk": {
      const desk = agent.desk === null ? undefined : map.desks[agent.desk];
      return desk ?? firstFree(map.spots.coffee, occupied);
    }
    case "shelf":
      return firstFree(map.spots.shelf, occupied);
    case "meeting":
      return firstFree(map.spots.meeting, occupied);
    case "sofa":
      return firstFree([...map.spots.sofa, ...map.spots.coffee], occupied);
    case "door":
      return map.door;
  }
}

// The smallest integer zoom that is at least 2 and fills the stage width as far as integers allow.
export const baseZoom = (stageWidth: number, map: OfficeMap) =>
  Math.max(2, Math.floor(stageWidth / (map.w * map.tile)));
export const stageHeight = (stageWidth: number, map: OfficeMap) =>
  map.h * map.tile * baseZoom(stageWidth, map);

export const tileAt = (x: number, y: number, tile: number): Tile => [
  Math.round(x / tile),
  Math.round(y / tile),
];

export interface WalkStep {
  x: number;
  y: number;
  ms: number;
}

// Tile-by-tile route from a sprite's top-left pixel position. A character caught between two
// tiles first returns to the tile it is mostly on, so it never cuts a corner past a blocked tile.
export function walkSteps(
  map: OfficeMap,
  pos: { x: number; y: number },
  to: Tile,
  pxPerSecond: number,
): WalkStep[] {
  const from = tileAt(pos.x, pos.y, map.tile);
  const points: [number, number][] = [];
  if (pos.x !== from[0] * map.tile || pos.y !== from[1] * map.tile) {
    points.push([from[0] * map.tile, from[1] * map.tile]);
  }
  for (const [tx, ty] of findPath(map, from, to)) points.push([tx * map.tile, ty * map.tile]);
  let at = pos;
  return points.map(([x, y]) => {
    const ms = (Math.hypot(x - at.x, y - at.y) / pxPerSecond) * 1000;
    at = { x, y };
    return { x, y, ms };
  });
}
