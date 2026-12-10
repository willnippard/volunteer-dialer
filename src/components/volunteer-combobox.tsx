"use client";

import { KeyboardEvent, useState } from "react";
import { displayName, nameKey } from "@/lib/volunteers/name";

/**
 * A text box that suggests volunteers to add, and offers to create one when the
 * name typed isn't taken. Our own menu rather than a <datalist>, which browsers
 * draw in a style of their own that CSS can't change.
 */
export function VolunteerCombobox({
  id,
  value,
  suggestions,
  taken,
  onChange,
  onPick,
}: {
  id: string;
  value: string;
  suggestions: string[];
  /** Every volunteer's name, including those already added: not to be offered as new. */
  taken: string[];
  onChange: (name: string) => void;
  onPick: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // The option the arrow keys are on; -1 is none, so Enter adds what was typed.
  const [active, setActive] = useState(-1);

  const key = nameKey(value);
  const options = suggestions
    .filter((name) => nameKey(name).includes(key))
    .map((name) => ({ name, label: name }));
  if (key && !taken.some((name) => nameKey(name) === key)) {
    const name = displayName(value);
    options.push({ name, label: `Add “${name}” as a new volunteer` });
  }
  const showing = open && options.length > 0;

  function close() {
    setOpen(false);
    setActive(-1);
  }

  function pick(name: string) {
    close();
    onPick(name);
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (options.length === 0) return;
      setOpen(true);
      const down = event.key === "ArrowDown";
      if (active < 0) setActive(down ? 0 : options.length - 1);
      else setActive((active + (down ? 1 : -1) + options.length) % options.length);
    } else if (event.key === "Enter" && showing && active >= 0) {
      event.preventDefault();
      pick(options[active].name);
    } else if (event.key === "Enter" || event.key === "Escape") {
      close();
    }
  }

  return (
    <div className="combobox">
      <input
        id={id}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={`${id}-options`}
        aria-activedescendant={showing && active >= 0 ? `${id}-option-${active}` : undefined}
        autoComplete="off"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onClick={() => setOpen(true)}
        onBlur={close}
        onKeyDown={handleKeyDown}
      />
      <ul id={`${id}-options`} role="listbox" aria-label="Volunteers" hidden={!showing}>
        {showing
          ? options.map((option, index) => (
              <li
                key={option.label}
                id={`${id}-option-${index}`}
                ref={(node) => {
                  if (index === active) node?.scrollIntoView?.({ block: "nearest" });
                }}
                role="option"
                aria-selected={index === active}
                // Keeps focus in the box, so the menu is still there to be clicked.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(option.name)}
              >
                {option.label}
              </li>
            ))
          : null}
      </ul>
    </div>
  );
}
