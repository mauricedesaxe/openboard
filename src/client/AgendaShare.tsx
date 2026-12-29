import { useState } from "react";

type ShareOutput = "agenda" | "json" | "calendar";

export function AgendaShareUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <section className="agenda-share" aria-labelledby="agenda-share-title">
      <div className="agenda-share-heading">
        <div>
          <div className="eyebrow">Published outputs unavailable</div>
          <h2 id="agenda-share-title">Share</h2>
        </div>
        <p>Published links could not be loaded.</p>
      </div>
      <div className="agenda-share-unavailable">
        <span role="status">Share is unavailable. Try again.</span>
        <button className="text-button" onClick={onRetry} type="button">
          Retry Share
        </button>
      </div>
    </section>
  );
}

export function AgendaShare({
  slug,
  revision,
}: {
  slug: string;
  revision: number;
}) {
  const [copyResult, setCopyResult] = useState<{
    output: ShareOutput;
    status: "success" | "error";
  }>();
  const origin = window.location.origin;
  const outputs: Array<{ output: ShareOutput; label: string; url: string }> = [
    {
      output: "agenda",
      label: "Public agenda",
      url: `${origin}/events/${slug}/schedule`,
    },
    {
      output: "json",
      label: "Schedule JSON",
      url: `${origin}/api/v1/events/${slug}/schedule`,
    },
    {
      output: "calendar",
      label: "iCalendar feed",
      url: `${origin}/api/v1/events/${slug}/schedule.ics`,
    },
  ];

  async function copy(output: ShareOutput, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopyResult({ output, status: "success" });
    } catch {
      setCopyResult({ output, status: "error" });
    }
  }

  return (
    <section className="agenda-share" aria-labelledby="agenda-share-title">
      <div className="agenda-share-heading">
        <div>
          <div className="eyebrow">Published revision {revision}</div>
          <h2 id="agenda-share-title">Share</h2>
        </div>
        <p>Use or copy any published output.</p>
      </div>
      <div className="agenda-share-outputs">
        {outputs.map(({ output, label, url }) => {
          const result =
            copyResult?.output === output ? copyResult.status : null;
          return (
            <div className="agenda-share-output" key={output}>
              <strong>{label}</strong>
              <a href={url}>{url}</a>
              <div className="agenda-share-action">
                <button
                  aria-label={`Copy ${label} URL`}
                  className="text-button"
                  onClick={() => void copy(output, url)}
                  type="button"
                >
                  Copy
                </button>
                {result && <CopyResult result={result} />}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function CopyResult({ result }: { result: "success" | "error" }) {
  return (
    <span
      className={result === "error" ? "form-error" : undefined}
      role="status"
    >
      {result === "success" ? "Copied" : "Copy failed. Use the link directly."}
    </span>
  );
}
