import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";

import {
  currentTimezoneName,
  matchTimezoneName,
  searchTimezones,
} from "../shared/timezones";

export function TimezoneField({
  disabled,
  id,
  onChange,
  value,
}: {
  disabled?: boolean;
  id: string;
  onChange: (timezone: string) => void;
  value: string;
}) {
  const picker = useTimezonePicker(value, onChange);
  const { active, listRef, open, options, selectedName, unmatched } = picker;

  return (
    <div className="timezone-field">
      <input
        aria-activedescendant={
          open && options[active] ? `${id}-option-${active}` : undefined
        }
        aria-autocomplete="list"
        aria-controls={open ? `${id}-options` : undefined}
        aria-expanded={open}
        aria-invalid={unmatched || undefined}
        autoComplete="off"
        disabled={disabled}
        id={id}
        onBlur={picker.leave}
        onChange={(event) => picker.search(event.target.value)}
        onClick={(event) => {
          if (open) return;
          // On focus is too early: WebKit drops that selection on mouse up.
          event.currentTarget.select();
          picker.show();
        }}
        onKeyDown={picker.handleKey}
        placeholder="Search by city, such as Kolkata"
        role="combobox"
        spellCheck={false}
        type="text"
        value={value}
      />
      {open && (
        <TimezoneOptions
          active={active}
          id={id}
          listRef={listRef}
          onChoose={picker.choose}
          options={options}
          selectedName={selectedName}
        />
      )}
      {open && options.length === 0 && (
        <p className="timezone-empty" role="status">
          No timezone matches “{value}”. Try the nearest large city.
        </p>
      )}
      {unmatched && (
        <span className="form-warning" role="status">
          “{value}” is not a timezone we recognize. Choose one from the list.
        </span>
      )}
    </div>
  );
}

function useTimezonePicker(
  value: string,
  onChange: (timezone: string) => void,
) {
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [active, setActive] = useState(-1);
  const listRef = useRef<HTMLUListElement>(null);
  const options = open ? searchTimezones(searching ? value : "") : [];
  const selectedName = currentTimezoneName(value);
  const unmatched = !open && value !== "" && !selectedName;

  useEffect(() => {
    if (!open) return;
    listRef.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function show() {
    setOpen(true);
    setSearching(false);
    setActive(
      searchTimezones("").findIndex(({ name }) => name === selectedName),
    );
  }

  function choose(name: string) {
    onChange(name);
    setOpen(false);
  }

  function leave() {
    setOpen(false);
    const match = matchTimezoneName(value);
    if (match && match !== value) onChange(match);
  }

  function search(text: string) {
    onChange(text);
    setOpen(true);
    setSearching(true);
    setActive(text ? 0 : -1);
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        show();
        return;
      }
      if (options.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current) =>
        Math.min(options.length - 1, Math.max(0, current + step)),
      );
    } else if (event.key === "Enter" && open) {
      event.preventDefault();
      const option =
        options[active] ?? (searching && value ? options[0] : undefined);
      if (option) choose(option.name);
      else setOpen(false);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  }

  return {
    active,
    choose,
    handleKey,
    leave,
    listRef,
    open,
    options,
    search,
    selectedName,
    show,
    unmatched,
  };
}

function TimezoneOptions({
  active,
  id,
  listRef,
  onChoose,
  options,
  selectedName,
}: {
  active: number;
  id: string;
  listRef: RefObject<HTMLUListElement | null>;
  onChoose: (name: string) => void;
  options: ReturnType<typeof searchTimezones>;
  selectedName: string | undefined;
}) {
  return (
    <ul
      aria-label="Matching zones"
      className="timezone-options"
      id={`${id}-options`}
      onMouseDown={(event) => event.preventDefault()}
      ref={listRef}
      role="listbox"
    >
      {options.map(({ name, olderName }, index) => (
        <li
          aria-selected={name === selectedName}
          className={index === active ? "timezone-option-active" : ""}
          id={`${id}-option-${index}`}
          key={name}
          onClick={() => onChoose(name)}
          role="option"
        >
          {name}
          {olderName && <small>formerly {olderName}</small>}
        </li>
      ))}
    </ul>
  );
}
