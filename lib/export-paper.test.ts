import { exportLayout } from "./export-layout";
import { backPage, ghostPlacement, paperRelief } from "./export-paper";
import { defaultPreferences } from "./preferences";

describe("紙質背景", () => {
  test("兩張一組互為背面,落單的透出前一張,只有一張時透出自己", () => {
    expect([0, 1, 2, 3].map((i) => backPage(i, 4))).toEqual([1, 0, 3, 2]);
    expect([0, 1, 2].map((i) => backPage(i, 3))).toEqual([1, 0, 1]);
    expect(backPage(0, 1)).toBe(0);
  });

  test("背面的字錯開半行,在下方留白之前淡出", () => {
    const layout = exportLayout(800, defaultPreferences);
    const { offset, fadeStart, fadeEnd } = ghostPlacement(layout, 1000);
    expect(offset).toBeCloseTo((layout.fontSize * layout.lineHeight) / 2);
    expect(fadeStart).toBeLessThan(fadeEnd);
    expect(fadeEnd).toBeLessThan(1000);
  });

  test("紙紋每次都一樣、夠淡,而且四邊接得起來", () => {
    const size = 128;
    const relief = paperRelief(size);
    expect(paperRelief(size)).toEqual(relief);
    expect(Math.max(...relief.map(Math.abs))).toBeLessThanOrEqual(0.121);
    // 接縫兩側的落差,不會比中間相鄰兩欄的落差大
    const gap = (a: number, b: number) => {
      let sum = 0;
      for (let y = 0; y < size; y += 1) sum += Math.abs(relief[y * size + a] - relief[y * size + b]);
      return sum / size;
    };
    expect(gap(size - 1, 0)).toBeLessThan(gap(63, 64) * 1.5);
  });
});
