import { Link } from "react-router";

import { formatDeadline } from "./event-format";

type AttentionItem = {
  key: string;
  severity: "critical" | "warning";
  title: string;
  detail: string;
  count: number;
  href: string;
  deadline: string | null;
};

type EventStatus = {
  key: string;
  label: string;
  value: string;
  detail: string;
  deadline?: string;
  href: string;
};

export function AttentionPanel({
  items,
  timezone,
}: {
  items: AttentionItem[];
  timezone: string;
}) {
  return (
    <section className="attention-panel">
      <div className="attention-heading">
        <div>
          <div className="eyebrow">Needs attention</div>
          <h2>Act on what blocks the event.</h2>
        </div>
        <span>{items.reduce((sum, item) => sum + item.count, 0)}</span>
      </div>
      {items.length === 0 ? (
        <div className="on-track">
          <strong>Everything is on track</strong>
          <span>No current event state needs action.</span>
        </div>
      ) : (
        <div className="attention-list">
          {items.map((item) => (
            <Link
              className={`attention-item attention-${item.severity}`}
              key={item.key}
              to={item.href}
            >
              <span className="attention-signal">
                {item.severity === "critical"
                  ? "Action required"
                  : "Check soon"}
              </span>
              <div>
                <strong>{item.title}</strong>
                <p>
                  {item.detail}
                  {item.deadline &&
                    ` Deadline: ${formatDeadline(item.deadline, timezone)}.`}
                </p>
              </div>
              <span aria-hidden="true">→</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

export function StatusPanel({
  slug,
  statuses,
  timezone,
}: {
  slug: string;
  statuses: EventStatus[];
  timezone: string;
}) {
  return (
    <section className="status-section">
      <div className="eyebrow">Event status</div>
      <div className="status-grid">
        {statuses.map((status) => (
          <Link
            className="status-card"
            key={status.key}
            to={`/events/${slug}/${status.href}`}
          >
            <span>{status.label}</span>
            <strong>{status.value}</strong>
            <p>
              {status.detail}
              {status.deadline &&
                ` ${formatDeadline(status.deadline, timezone)}`}
            </p>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function ReviewerHome({
  reviewer,
  slug,
  timezone,
}: {
  reviewer: {
    roundStatus: string;
    remaining: number;
    assigned: number;
    cfpDeadline: string | null;
    cfpDeadlinePassed: boolean;
  };
  slug: string;
  timezone: string;
}) {
  return (
    <section className="reviewer-home">
      <div className="eyebrow">Your review round</div>
      <div className="reviewer-home-grid">
        <div>
          <span>Round</span>
          <strong>{reviewer.roundStatus}</strong>
        </div>
        <div>
          <span>Reviews remaining</span>
          <strong>{reviewer.remaining}</strong>
        </div>
        <div>
          <span>Assigned</span>
          <strong>{reviewer.assigned}</strong>
        </div>
        <div>
          <span>
            {reviewer.cfpDeadlinePassed ? "CFP closed" : "CFP deadline"}
          </span>
          <strong>
            {reviewer.cfpDeadline
              ? formatDeadline(reviewer.cfpDeadline, timezone)
              : "Not available"}
          </strong>
        </div>
      </div>
      <Link
        className="primary-button link-button"
        to={`/events/${slug}/review`}
      >
        My reviews
      </Link>
    </section>
  );
}
