import { describe, expect, it } from "vitest";
import { type ListLayoutInput, listLayout } from "./listLayout";

const base: ListLayoutInput = {
  viewportWidth: 1024,
  containerWidth: 784,
  hasCustomColumns: false,
  propertyWidths: [],
  multiUser: true,
  coarse: false,
  dueWidth: 80,
  labelsWidth: 120,
  idWidth: 64,
  maxDepth: 0,
};

describe("list layout widths", () => {
  it("stacks phone rows without custom columns and forces no width", () => {
    for (const viewportWidth of [360, 390]) {
      expect(listLayout({ ...base, viewportWidth, containerWidth: viewportWidth - 40 })).toMatchObject({
        stacked: true,
        minWidth: null,
      });
    }
  });

  it("lets custom columns scroll on phones but counts only visible columns", () => {
    const custom = listLayout({
      ...base,
      viewportWidth: 390,
      containerWidth: 350,
      hasCustomColumns: true,
      propertyWidths: [160],
    });
    expect(custom.stacked).toBe(false);
    expect(custom.showId).toBe(false);
    expect(custom.showChevron).toBe(false);
    expect(custom.showLabels).toBe(false);
    expect(custom.minWidth).not.toBeNull();
    const hiddenColumns = listLayout({
      ...base,
      viewportWidth: 390,
      containerWidth: 350,
      hasCustomColumns: true,
      propertyWidths: [160],
      idWidth: 200,
      labelsWidth: 200,
    });
    expect(hiddenColumns.minWidth).toBe(custom.minWidth);
  });

  it("fits a default board at 1024 and above sm", () => {
    const desktop = listLayout(base);
    expect(desktop).toMatchObject({
      stacked: false,
      showId: true,
      showChevron: true,
      showLabels: true,
    });
    expect(desktop.minWidth).toBeLessThanOrEqual(784);
    expect(desktop.minWidth).toBeGreaterThan(0);
    const solo = listLayout({ ...base, multiUser: false });
    expect(solo.minWidth).toBeLessThanOrEqual(784);
    const wide = listLayout({ ...base, viewportWidth: 1440, containerWidth: 1200 });
    expect(wide.minWidth).toBeLessThanOrEqual(1200);
    expect(wide.stacked).toBe(false);
  });

  it("does not count hidden labels at a narrow container", () => {
    const noLabels = listLayout({ ...base, viewportWidth: 640, containerWidth: 600, labelsWidth: 0 });
    const hiddenLabels = listLayout({ ...base, viewportWidth: 640, containerWidth: 600, labelsWidth: 160 });
    expect(noLabels.showLabels).toBe(false);
    expect(hiddenLabels.showLabels).toBe(false);
    expect(hiddenLabels.minWidth).toBe(noLabels.minWidth);
    expect(noLabels.minWidth).toBeLessThanOrEqual(600);
  });

  it("allows wider minimums when custom columns need them", () => {
    const withProps = listLayout({ ...base, hasCustomColumns: true, propertyWidths: [160, 152] });
    expect(withProps.minWidth).toBeGreaterThan(listLayout(base).minWidth ?? 0);
  });
});
