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

  it("refuses an address that has the form of an id, since requests may name a workspace by either", () => {
    const id = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    for (const slug of [id, id.toUpperCase(), ` ${id} `]) {
      expect(() => validateSlug(slug)).toThrow("The address can't look like an id");
    }
    for (const slug of [id.slice(1), `${id}0`, id.replaceAll("-", "")]) expect(validateSlug(slug)).toBe(slug);
  });

  it("makes a valid address from any name", () => {
    expect(slugFor("Müller & Söhne GmbH")).toBe("muller-sohne-gmbh");
    expect(slugFor("Workspace")).toBe("workspace-1");
    expect(slugFor("Settings!")).toBe("settings-1");
    expect(slugFor("日本語")).toBe("main");
    const id = "3F2504E0-4F89-41D3-9A0C-0305E82C3301";
    expect(slugFor(id)).toBe(`${id.toLowerCase()}-1`);
    const names = [
      ...RESERVED_SLUGS,
      "-",
      "a".repeat(200),
      `${"a".repeat(47)} b`,
      "ﬁle",
      "İstanbul",
      "x-",
      id,
    ];
    for (const name of names) expect(validateSlug(slugFor(name)), name).toBe(slugFor(name));
  });
});
