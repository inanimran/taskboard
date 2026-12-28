import { useState } from "react";
import { McpSection } from "../../components/settings/McpSection";
import { type CreatedToken, TokensSection } from "../../components/settings/TokensSection";

export function KeysPage() {
  const [createdToken, setCreatedToken] = useState<CreatedToken | null>(null);

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7">
          Agent keys
        </h1>
        <p className="mt-0.5 text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
          Personal keys for your AI agents and CLI. Keys never have admin rights.
        </p>
      </div>
      <TokensSection
        createdToken={createdToken}
        onCreated={setCreatedToken}
        onDismiss={() => setCreatedToken(null)}
      />
      <McpSection token={createdToken?.token ?? null} />
    </div>
  );
}
