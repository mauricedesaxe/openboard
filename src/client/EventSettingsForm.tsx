import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { formatEventDateRange } from "../shared/date-time";
import type { EventSettingsInput } from "../shared/events";

import { Field } from "./Field";
import { MutationStatus } from "./MutationStatus";
import { TimezoneField } from "./TimezoneField";
import { formatDeadline } from "./event-format";
import {
  callsAffectedBySettings,
  repairedDeadline,
  repairedDeadlineValue,
  settingsToSave,
  type ProposalCall,
} from "./event-settings";
import { useMutationStatuses } from "./mutation-feedback";
import { useTRPC } from "./trpc";

type SettingsEvent = {
  name: string;
  slug: string;
  startsOn: string;
  endsOn: string;
  timezone: string;
  revision: number;
};

function settingsInput(event: SettingsEvent): EventSettingsInput {
  return {
    name: event.name,
    slug: event.slug,
    startsOn: event.startsOn,
    endsOn: event.endsOn,
    timezone: event.timezone,
    expectedRevision: event.revision,
  };
}

function useSaveSettings(
  slug: string,
  onSaved: (saved: SettingsEvent) => void,
) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const mutation = useMutation(
    trpc.events.updateSettings.mutationOptions({
      onSuccess: async (saved) => {
        onSaved(saved);
        const { cfps, events } = trpc;
        await Promise.all([
          queryClient.invalidateQueries(cfps.getSetup.queryFilter({ slug })),
          queryClient.invalidateQueries(
            cfps.publicByEventSlug.queryFilter({ slug }),
          ),
          queryClient.invalidateQueries(events.get.queryFilter({ slug })),
          queryClient.invalidateQueries(events.workspace.queryFilter({ slug })),
          queryClient.invalidateQueries(events.list.queryFilter()),
        ]);
      },
    }),
  );
  const feedback = useMutationStatuses([
    {
      mutation,
      mutationKey: trpc.events.updateSettings.mutationKey(),
      success: "Event settings saved",
    },
  ]);
  return { feedback, mutation };
}

export function EventSettingsForm({ event }: { event: SettingsEvent }) {
  const trpc = useTRPC();
  const [input, setInput] = useState(() => settingsInput(event));
  const [validationError, setValidationError] = useState<string>();
  const [openedAt] = useState(() => new Date());
  const [repairs, setRepairs] = useState<Record<string, string>>({});
  const setup = useQuery(
    trpc.cfps.getSetup.queryOptions({ slug: event.slug }),
  ).data;
  const { stranded, shownInNewZone } = callsAffectedBySettings({
    calls: [setup?.open, setup?.draft].filter((call) => call != null),
    current: event,
    proposed: input,
    now: openedAt,
  });
  const { feedback, mutation } = useSaveSettings(event.slug, (saved) => {
    setInput(settingsInput(saved));
    setRepairs({});
  });
  const error = validationError ?? mutation.error?.message;

  function update(change: Partial<EventSettingsInput>) {
    setValidationError(undefined);
    setInput((current) => ({ ...current, ...change }));
  }

  function submit(submitted: FormEvent) {
    submitted.preventDefault();
    const settings = settingsToSave({
      current: event,
      proposed: input,
      stranded,
      repairs,
      now: new Date(),
    });
    setValidationError(settings.ok ? undefined : settings.problem);
    if (settings.ok) mutation.mutate(settings.value);
  }

  return (
    <div className="page">
      <SettingsHeading event={event} />
      <MutationStatus error={feedback.error} success={feedback.success} />
      <form className="form-board settings-form" onSubmit={submit}>
        <EventDetailFields
          disabled={mutation.isPending}
          input={input}
          onChange={update}
          shownInNewZone={shownInNewZone}
        />
        {stranded.map((call) => {
          const value = repairedDeadlineValue(call, repairs, input.timezone);
          return (
            <DeadlineRepairField
              call={call}
              disabled={mutation.isPending}
              endsOn={input.endsOn}
              key={call.id}
              onChange={(typed) => {
                setValidationError(undefined);
                setRepairs((current) => ({ ...current, [call.id]: typed }));
              }}
              repaired={
                repairedDeadline({
                  current: event,
                  proposed: input,
                  localDateTime: value,
                  now: openedAt,
                }) !== undefined
              }
              timezone={input.timezone}
              value={value}
            />
          );
        })}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button
          className="primary-button"
          disabled={mutation.isPending}
          type="submit"
        >
          {mutation.isPending ? "Saving…" : "Save event settings"}
        </button>
      </form>
    </div>
  );
}

function SettingsHeading({ event }: { event: SettingsEvent }) {
  return (
    <section className="review-heading">
      <div>
        <div className="eyebrow">Settings</div>
        <h1>{event.name}</h1>
        <p>
          {formatEventDateRange(event.startsOn, event.endsOn)} ·{" "}
          {event.timezone}
        </p>
      </div>
    </section>
  );
}

function EventDetailFields({
  disabled,
  input,
  onChange,
  shownInNewZone,
}: {
  disabled: boolean;
  input: EventSettingsInput;
  onChange: (change: Partial<EventSettingsInput>) => void;
  shownInNewZone: ProposalCall[];
}) {
  return (
    <>
      <Field label="Event name" name="settings-name">
        <input
          disabled={disabled}
          id="settings-name"
          onChange={(change) => onChange({ name: change.target.value })}
          required
          value={input.name}
        />
      </Field>
      <div className="field-pair">
        <Field label="Starts" name="settings-startsOn">
          <input
            disabled={disabled}
            id="settings-startsOn"
            onChange={(change) => onChange({ startsOn: change.target.value })}
            required
            type="date"
            value={input.startsOn}
          />
        </Field>
        <Field label="Ends" name="settings-endsOn">
          <input
            disabled={disabled}
            id="settings-endsOn"
            min={input.startsOn}
            onChange={(change) => onChange({ endsOn: change.target.value })}
            required
            type="date"
            value={input.endsOn}
          />
        </Field>
      </div>
      <Field
        hint="All deadlines and agenda times use this zone"
        label="Timezone"
        name="settings-timezone"
      >
        <TimezoneField
          disabled={disabled}
          id="settings-timezone"
          onChange={(timezone) => onChange({ timezone })}
          value={input.timezone}
        />
        {shownInNewZone.map((call) => (
          <span className="form-warning" key={call.id} role="status">
            “{call.name}” still closes at the same moment, shown in the new zone
            as {formatDeadline(call.deadline, input.timezone)}.
          </span>
        ))}
      </Field>
    </>
  );
}

function DeadlineRepairField({
  call,
  disabled,
  endsOn,
  onChange,
  repaired,
  timezone,
  value,
}: {
  call: ProposalCall;
  disabled: boolean;
  endsOn: string;
  onChange: (value: string) => void;
  repaired: boolean;
  timezone: string;
  value: string;
}) {
  const id = `settings-deadline-${call.id}`;
  return (
    <Field
      hint={`On or before ${formatEventDateRange(endsOn, endsOn)} · ${timezone}`}
      label={`Proposal deadline · ${call.name}`}
      name={id}
    >
      <input
        disabled={disabled}
        id={id}
        onChange={(change) => onChange(change.target.value)}
        type="datetime-local"
        value={value}
      />
      {!repaired && (
        <span className="form-warning" role="status">
          Choose a future deadline on or before the event’s new last day. Both
          changes save together.
        </span>
      )}
    </Field>
  );
}
