import { describe, expect, it } from "vitest";
import {
  base64urlDecode,
  base64urlEncode,
  timingSafeEqual,
  timingSafeEqualBytes,
} from "../src/bytes";

describe("bytes", () => {
  it("round-trips every length 0..40", () => {
    for (let n = 0; n <= 40; n++) {
      const bytes = new Uint8Array(n).map((_, i) => (i * 37 + n) & 255);
      const encoded = base64urlEncode(bytes);
      expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(base64urlDecode(encoded)).toEqual(bytes);
    }
  });

  it('decode rejects "+", "/", "=" and length % 4 === 1', () => {
    expect(base64urlDecode("ab+d")).toBeNull();
    expect(base64urlDecode("ab/d")).toBeNull();
    expect(base64urlDecode("abc=")).toBeNull();
    expect(base64urlDecode("abcde")).toBeNull();
  });

  it("timingSafeEqualBytes false on different lengths", () => {
    expect(timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
    expect(timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
  });

  it("timingSafeEqual compares strings", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "ab")).toBe(false);
  });
});
