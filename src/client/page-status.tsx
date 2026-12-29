export function SessionUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <main className="full-status">
      <span>We couldn’t check your session.</span>
      <button className="text-button" onClick={onRetry} type="button">
        Try again
      </button>
    </main>
  );
}

export function BoardStatus({
  detail,
  label,
}: {
  detail?: string;
  label: string;
}) {
  return (
    <section className="empty-board">
      <h2>{label}</h2>
      {detail && <p>{detail}</p>}
    </section>
  );
}
