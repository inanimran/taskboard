import { describe, expect, it } from "vitest";
import { RESERVED_SLUGS, slugFor, validateSlug } from "./slugs";

describe("workspace addresses", () => {
  it("takes lowercase letters, numbers and dashes between them", () => {
    for (const slug of ["a", "7", "acme", "acme-2", "a--b", "x".repeat(50)])
      expect(validateSlug(slug)).toBe(slug);
    expect(validateSlug("  Acme ")).toBe("acme");
    for (const slug of ["", " ", "-a", "a-", "a b", "a_b", "a.b", "a/b", "é", "x".repeat(51)]) {
      expect(() => validateSlug(slug), slug).toThrow(expect.objectContaining({ code: "invalid" }));
    }
  });

  it("refuses every reserved name, however it is written", () => {
    expect(RESERVED_SLUGS.has("workspace")).toBe(true);
    for (const slug of RESERVED_SLUGS) {
      expect(slug).toMatch(/^[a-z0-9-]+$/);
      expect(() => validateSlug(slug)).toThrow(`The address can't be "${slug}"`);
      expect(() => validateSlug(` ${slug.toUpperCase()} `)).toThrow();
    }
  });

  it("makes a valid address from any name", () => {
    expect(slugFor("Müller & Söhne GmbH")).toBe("muller-sohne-gmbh");
    expect(slugFor("Workspace")).toBe("workspace-1");
    expect(slugFor("Settings!")).toBe("settings-1");
    expect(slugFor("日本語")).toBe("main");
    const names = [...RESERVED_SLUGS, "-", "a".repeat(200), `${"a".repeat(47)} b`, "ﬁle", "İstanbul", "x-"];
    for (const name of names) expect(validateSlug(slugFor(name)), name).toBe(slugFor(name));
  });
});
