import { useEffect, useId, useRef, useState } from "react";
import {
  filterSettingsModelOptions,
  type SettingsModelOption,
} from "../utils/settings-onboarding-logic.js";

export function ModelPicker({
  label,
  searchLabel,
  noMatchesLabel,
  catalogMessage,
  options,
  value,
  onChange,
}: {
  label: string;
  searchLabel: string;
  noMatchesLabel: string;
  catalogMessage?: string;
  options: readonly SettingsModelOption[];
  value: string;
  onChange: (key: string) => void;
}) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);

  const selected = options.find(({ key }) => key === value);
  const matches = filterSettingsModelOptions(options, search);
  const active = matches[activeIndex];

  useEffect(() => {
    listRef.current?.children[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const select = (key: string) => {
    if (key !== value) onChange(key);
    panelRef.current?.hidePopover();
  };

  return (
    <div className="ts-field-row">
      <label id={`${id}-label`} className="ts-field-label" htmlFor={`${id}-trigger`}>
        {label}
      </label>
      <button
        id={`${id}-trigger`}
        type="button"
        className="ts-select ts-model-trigger"
        popoverTarget={`${id}-panel`}
        aria-haspopup="dialog"
        aria-labelledby={`${id}-label ${id}-value`}
      >
        <span id={`${id}-value`}>{selected?.label}</span>
        <span className="ts-model-chevron" aria-hidden="true" />
      </button>
      <div
        id={`${id}-panel`}
        ref={panelRef}
        className="ts-model-popover"
        popover="auto"
        role="dialog"
        aria-labelledby={`${id}-label`}
        onToggle={(event) => {
          setSearch("");
          setActiveIndex(-1);
          if (event.newState === "open") searchRef.current?.focus();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.hidePopover();
          }
        }}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (next instanceof HTMLElement && next.id !== `${id}-trigger` &&
              !event.currentTarget.contains(next) && event.currentTarget.matches(":popover-open")) {
            event.currentTarget.hidePopover();
          }
        }}
      >
        <input
          ref={searchRef}
          type="search"
          className="ts-input"
          role="combobox"
          aria-label={searchLabel}
          aria-controls={`${id}-list`}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={active ? `${id}-option-${activeIndex}` : undefined}
          placeholder={searchLabel}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setActiveIndex(0);
            if (listRef.current) listRef.current.scrollTop = 0;
          }}
          onKeyDown={(event) => {
            if (!matches.length) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const last = matches.length - 1;
              setActiveIndex(event.key === "ArrowDown"
                ? Math.min(activeIndex + 1, last)
                : activeIndex < 0 ? last : Math.max(activeIndex - 1, 0));
            } else if (event.key === "Enter" && active) {
              event.preventDefault();
              select(active.key);
            }
          }}
        />
        <ul id={`${id}-list`} ref={listRef} className="ts-model-results" role="listbox" aria-labelledby={`${id}-label`}>
          {matches.map((option, index) => (
            <li
              id={`${id}-option-${index}`}
              key={option.key}
              className={`ts-model-option${activeIndex === index ? " is-active" : ""}`}
              role="option"
              aria-selected={value === option.key}
              onClick={() => select(option.key)}
            >
              {option.label}
            </li>
          ))}
        </ul>
        {(catalogMessage || matches.length === 0) && (
          <div className="ts-model-empty" role="status">{catalogMessage ?? noMatchesLabel}</div>
        )}
      </div>
    </div>
  );
}
