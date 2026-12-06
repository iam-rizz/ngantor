import { describe, expect, it } from "vitest";
import { stackTags, type TagBox } from "../src/tags";

const box = (x: number, y: number, extra: Partial<TagBox> = {}): TagBox => ({
  x,
  y,
  w: 40,
  h: 12,
  ...extra,
});

describe("stackTags", () => {
  it("keeps apart tags at 0", () => {
    expect(stackTags([box(0, 0), box(100, 0), box(0, 50)])).toEqual([0, 0, 0]);
  });

  it("does not count touching edges as overlap", () => {
    expect(stackTags([box(0, 0), box(40, 0), box(0, 12)])).toEqual([0, 0, 0]);
  });

  it("moves the second of two identical tags down by h + gap", () => {
    expect(stackTags([box(10, 10), box(10, 10)])).toEqual([0, 14]);
  });

  it("three tags in one spot get 0, h+gap, 2(h+gap)", () => {
    expect(stackTags([box(5, 5), box(5, 5), box(5, 5)])).toEqual([0, 14, 28]);
  });

  it("selected tag stays put", () => {
    expect(stackTags([box(5, 5), box(5, 5, { pinned: true })])).toEqual([14, 0]);
  });

  it("stops after three shifts", () => {
    const boxes = Array.from({ length: 6 }, () => box(0, 0));
    const offsets = stackTags(boxes);
    expect(offsets).toEqual([0, 14, 28, 42, 42, 42]);
  });

  it("is deterministic for equal positions", () => {
    const a = box(0, 0);
    const b = box(0, 0);
    expect(stackTags([a, b])).toEqual([0, 14]);
    expect(stackTags([b, a])).toEqual([0, 14]);
  });

  it("orders by y, then x, then input index", () => {
    expect(stackTags([box(0, 6), box(0, 0)])).toEqual([14, 0]);
    expect(stackTags([box(10, 0), box(0, 0)])).toEqual([14, 0]);
  });

  it("honours a custom gap", () => {
    expect(stackTags([box(0, 0), box(0, 0)], 0)).toEqual([0, 12]);
  });

  it("returns an empty list for no boxes", () => {
    expect(stackTags([])).toEqual([]);
  });
});
