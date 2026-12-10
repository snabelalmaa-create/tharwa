import { describe, expect, it } from "vitest";
import { addH, formatSar, parseSar, sumH } from "../src/money";

describe("money (halalas)", () => {
  it("parses SAR strings exactly", () => {
    expect(parseSar("0.10")).toBe(10);
    expect(parseSar("1,234.5")).toBe(123450);
    expect(parseSar("7000")).toBe(700000);
    expect(parseSar("-12.34")).toBe(-1234);
  });
  it("rejects more than two decimals and garbage", () => {
    expect(() => parseSar("1.234")).toThrow();
    expect(() => parseSar("abc")).toThrow();
    expect(() => parseSar("1e5")).toThrow();
  });
  it("has no float drift: 0.1 + 0.2 = 0.30", () => {
    expect(formatSar(addH(parseSar("0.1"), parseSar("0.2")))).toBe("0.30");
    // ألف عملية بـ 0.01 = 10.00 بالضبط
    expect(formatSar(sumH(Array(1000).fill(1)))).toBe("10.00");
  });
  it("formats with English digits and grouping", () => {
    expect(formatSar(123456789)).toBe("1,234,567.89");
    expect(formatSar(-5)).toBe("-0.05");
  });
  it("rejects unsafe integers", () => {
    expect(() => addH(Number.MAX_SAFE_INTEGER, 1)).toThrow();
  });
});
