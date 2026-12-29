"use client";
/**
 * Tabs that remember the selection in the URL hash, so a tab can be linked
 * to and survives a reload. Only the selected panel is mounted.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export type TabItem = { id: string; label: string; content: ReactNode };

export function Tabs({ items, label }: { items: TabItem[]; label: string }) {
  const [requested, setRequested] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const read = () => setRequested(window.location.hash.slice(1) || null);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  const selected = items.find((item) => item.id === requested) ?? items[0];

  useEffect(() => {
    // On phones the row scrolls sideways; keep the selected tab visible.
    const list = listRef.current;
    const tab = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !tab) return;
    const left = tab.offsetLeft - list.offsetLeft;
    if (left < list.scrollLeft || left + tab.offsetWidth > list.scrollLeft + list.clientWidth) {
      list.scrollLeft = left - 16;
    }
  }, [selected.id]);

  const select = (id: string) => {
    setRequested(id);
    const { pathname, search } = window.location;
    window.history.replaceState(null, "", `${pathname}${search}#${id}`);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = items.findIndex((item) => item.id === selected.id);
    const target =
      event.key === "ArrowRight"
        ? (index + 1) % items.length
        : event.key === "ArrowLeft"
          ? (index - 1 + items.length) % items.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : null;
    if (target === null) return;
    event.preventDefault();
    select(items[target].id);
    document.getElementById(`tab-${items[target].id}`)?.focus();
  };

  return (
    <div>
      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="flex gap-5 overflow-x-auto border-b border-seam [scrollbar-width:none]"
      >
        {items.map((item) => {
          const active = item.id === selected.id;
          return (
            <button
              key={item.id}
              id={`tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`panel-${item.id}`}
              tabIndex={active ? 0 : -1}
              onClick={() => select(item.id)}
              className={`-mb-px shrink-0 border-b-2 py-2.5 text-[13px] focus-visible:outline-offset-[-2px] ${
                active ? "border-ink font-medium text-ink" : "border-transparent text-ink/65 hover:text-ink"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <div id={`panel-${selected.id}`} role="tabpanel" aria-labelledby={`tab-${selected.id}`} className="pt-4">
        {selected.content}
      </div>
    </div>
  );
}
