export type Tile = [number, number];
export type SpotList = "shelf" | "meeting" | "sofa" | "coffee";

// One character per tile, drawn by art.ts. Rows 0-9 follow the approved mockup;
// row 9 holds the two extra desks and the door moved down one row to make room.
//   # wall  W window  B bookshelf  K counter  C coffee machine  P plant
//   T meeting table  S sofa  d desk  E door  . floor
export const FLOOR_PLAN: readonly string[] = [
  "#WW###WW###WW###WW###WW#",
  "#BBBBBB.........KKKC..P#",
  "#......................#",
  "#.dd..dd..dd....TTTT...#",
  "#...............TTTT...#",
  "#......................#",
  "#.dd..dd..dd...........#",
  "#......................#",
  "#P...............SSS..P#",
  "#.dd..dd...............#",
  "#......................#",
  "###########E############",
];

// Desk N is the chair tile just below its desk; the agent sits there facing the screen.
export const DESKS: Tile[] = [
  [2, 4],
  [6, 4],
  [10, 4],
  [2, 7],
  [6, 7],
  [10, 7],
  [2, 10],
  [6, 10],
];

export const SPOTS: Record<SpotList, Tile[]> = {
  shelf: [
    [1, 2],
    [2, 2],
    [3, 2],
    [4, 2],
    [5, 2],
    [6, 2],
  ],
  // Mockup spots, reordered so consecutive arrivals do not stand on adjacent tiles.
  meeting: [
    [15, 3],
    [20, 4],
    [17, 5],
    [20, 3],
    [15, 4],
    [18, 5],
  ],
  coffee: [
    [16, 2],
    [17, 2],
    [18, 2],
    [19, 2],
  ],
  sofa: [
    [17, 8],
    [18, 8],
    [19, 8],
  ],
};

export const DOOR: Tile = [11, 11];

// Characters the agents cannot walk through.
export const BLOCKING = "#WBKCPTSd";
