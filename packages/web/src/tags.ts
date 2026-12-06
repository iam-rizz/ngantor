export interface TagBox {
  x: number;
  y: number;
  w: number;
  h: number;
  pinned?: boolean;
}

export const MAX_TAG_SHIFTS = 3;

const overlaps = (a: TagBox, ay: number, b: TagBox, by: number): boolean =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 && ay < by + b.h && by < ay + a.h;

export function stackTags(boxes: TagBox[], gap = 2): number[] {
  const offsets = boxes.map(() => 0);
  const placed: number[] = [];
  const rest: number[] = [];
  boxes.forEach((b, i) => {
    (b.pinned ? placed : rest).push(i);
  });
  rest.sort((i, j) => {
    const a = boxes[i] as TagBox;
    const b = boxes[j] as TagBox;
    return a.y - b.y || a.x - b.x || i - j;
  });
  for (const i of rest) {
    const b = boxes[i] as TagBox;
    let shift = 0;
    while (
      shift < MAX_TAG_SHIFTS &&
      placed.some((j) =>
        overlaps(
          b,
          b.y + shift * (b.h + gap),
          boxes[j] as TagBox,
          (boxes[j] as TagBox).y + (offsets[j] as number),
        ),
      )
    ) {
      shift++;
    }
    offsets[i] = shift * (b.h + gap);
    placed.push(i);
  }
  return offsets;
}
