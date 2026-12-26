import { Copy } from "lucide-react";
import { useEffect, useRef } from "react";
import { errorMessage } from "../../api/client";
import { copyText } from "../../lib/clipboard";
import { Button, useToast } from "../../ui";

export function McpSection({ token }: { token: string | null }) {
  const { toast } = useToast();
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (window.location.hash !== "#mcp") return;
    const id = requestAnimationFrame(() => sectionRef.current?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(id);
  }, []);

  const mcpUrl =
    typeof window !== "undefined" ? `${window.location.origin}/mcp` : "http://localhost:4820/mcp";
  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        taskboard: {
          type: "http",
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${token ?? "<your-api-token>"}`,
          },
        },
      },
    },
    null,
    2,
  );

  const handleCopy = async (text: string, label: string) => {
    try {
      await copyText(text);
      toast({ title: `${label} copied`, variant: "success" });
    } catch (err) {
      toast({
        title: "Copy failed",
        description: errorMessage(err, err instanceof Error ? err.message : "Could not copy to clipboard."),
        variant: "danger",
      });
    }
  };

  return (
    <section
      ref={sectionRef}
      id="mcp"
      className="scroll-mt-6 space-y-2 rounded-[var(--radius-lg)] border border-border bg-surface p-4"
    >
      <div className="flex items-center gap-2">
        <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6">
          Agents / MCP
        </h2>
      </div>
      <p className="text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
        {token
          ? "Your new token is filled in."
          : "Connect MCP-compatible agents using an API token created above."}
      </p>

      <div className="space-y-1 pt-2">
        <span className="text-xs font-medium text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          MCP endpoint
        </span>
        <div className="flex items-center gap-2">
          <code className="flex h-7 min-w-0 flex-1 items-center overflow-x-auto rounded-[var(--radius-md)] bg-surface-subtle px-2 font-mono text-xs text-ink pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-secondary)]">
            {mcpUrl}
          </code>
          <Button size="md" variant="secondary" onClick={() => void handleCopy(mcpUrl, "MCP URL")}>
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Copy</span>
          </Button>
        </div>
      </div>

      <div className="space-y-1 pt-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
            Sample MCP config
          </span>
          <Button size="md" variant="ghost" onClick={() => void handleCopy(mcpSnippet, "MCP config")}>
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Copy snippet</span>
          </Button>
        </div>
        <pre className="overflow-x-auto rounded-[var(--radius-md)] bg-surface-subtle p-3 font-mono text-xs text-ink pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {mcpSnippet}
        </pre>
      </div>
    </section>
  );
}
