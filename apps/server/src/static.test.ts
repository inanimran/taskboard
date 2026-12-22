import { describe, expect, it } from "vitest";
import { renderIndexHtml } from "./static";

describe("renderIndexHtml", () => {
  it("escapes a hostile app name in the title and meta tag", () => {
    const template =
      '<!doctype html><html><head><meta name="app-name" content="taskboard" /><title>taskboard</title></head><body></body></html>';
    const html = renderIndexHtml(template, `Tom's <Tasks> & "Home"`);
    expect(html).not.toContain("<Tasks>");
    expect(html).toContain(`<title>Tom&#39;s &lt;Tasks&gt; &amp; &quot;Home&quot;</title>`);
    expect(html).toContain(
      `<meta name="app-name" content="Tom&#39;s &lt;Tasks&gt; &amp; &quot;Home&quot;" />`,
    );
  });
});
