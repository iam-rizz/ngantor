import type { PublicAgent } from "@ngantor/core";
import { DESKS, DOOR, SPOTS, type Tile } from "../scripts/default-office";
import { TILE } from "./art";
import type { OfficeMap } from "./map";

export type { SpotList, Tile } from "../scripts/default-office";

export { TILE };
export const MAP = { w: 24, h: 12 } as const;

export { DESKS, DOOR, FLOOR_PLAN, SPOTS } from "../scripts/default-office";

export const tileKey = ([x, y]: Tile): string => `${x},${y}`;

function firstFree(list: Tile[], occupied: Set<string>): Tile {
  return list.find((t) => !occupied.has(tileKey(t))) ?? list[0];
}

// `occupied` holds the targets of every other agent, so the caller must leave this agent's own target out.
export function spotFor(agent: PublicAgent, occupied: Set<string>): Tile {
  switch (agent.spot) {
    case "desk": {
      const desk = agent.desk === null ? undefined : DESKS[agent.desk];
      return desk ?? firstFree(SPOTS.coffee, occupied);
    }
    case "shelf":
      return firstFree(SPOTS.shelf, occupied);
    case "meeting":
      return firstFree(SPOTS.meeting, occupied);
    case "sofa":
      return firstFree([...SPOTS.sofa, ...SPOTS.coffee], occupied);
    case "door":
      return DOOR;
  }
}

// Same behaviour as spotFor, with positions taken from the loaded Tiled map.
export function spotForMap(agent: PublicAgent, occupied: Set<string>, map: OfficeMap): Tile {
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
