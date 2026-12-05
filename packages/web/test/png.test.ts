import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { encodePng, rgbaPainter } from "../scripts/png";

const u32 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset).getUint32(o);

function chunks(png: Uint8Array): { type: string; data: Uint8Array; crc: number }[] {
  const out = [];
  let o = 8;
  while (o < png.length) {
    const len = u32(png, o);
    out.push({
      type: String.fromCharCode(...png.slice(o + 4, o + 8)),
      data: png.slice(o + 8, o + 8 + len),
      crc: u32(png, o + 8 + len),
    });
    o += 12 + len;
  }
  return out;
}

describe("png", () => {
  const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 9, 8, 7, 6]);
  const png = encodePng(2, 2, rgba);

  it("starts with the PNG signature and an IHDR for the given size", () => {
    expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = chunks(png)[0];
    expect(ihdr.type).toBe("IHDR");
    expect(u32(ihdr.data, 0)).toBe(2);
    expect(u32(ihdr.data, 4)).toBe(2);
    expect([...ihdr.data.slice(8)]).toEqual([8, 6, 0, 0, 0]);
  });

  it("IDAT inflates to filtered scanlines of the input", () => {
    const idat = chunks(png).find((c) => c.type === "IDAT");
    const raw = inflateSync(idat?.data ?? new Uint8Array());
    expect([...raw]).toEqual([0, ...rgba.slice(0, 8), 0, ...rgba.slice(8)]);
  });

  it("crc of IEND is ae426082", () => {
    const iend = chunks(png).at(-1);
    expect(iend?.type).toBe("IEND");
    expect(iend?.crc).toBe(0xae426082);
  });

  it("rgbaPainter blends source over", () => {
    const buf = new Uint8Array(4);
    const R = rgbaPainter(buf, 1);
    R(0, 0, 1, 1, 0xff0000);
    R(0, 0, 1, 1, 0x0000ff, 0.5);
    expect([...buf]).toEqual([128, 0, 128, 255]);
  });
});
