"use client";
/**
 * "Find a market" dialog. Opens from the header, or with "/" or Ctrl/Cmd+K.
 * Type to filter, arrow keys to move, Enter to open.
 */
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { getMarkets } from "@/lib/api";
import type { Market } from "@/types/domain";

function matches(market: Market, query: string): boolean {
  const haystack = `${market.name} ${market.region} ${market.code.replace(/_/g, " ")}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

export function MarketFinder() {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const loadedRef = useRef(false);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const results = useMemo(() => markets.filter((market) => matches(market, query.trim())), [markets, query]);

  const open = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    setQuery("");
    setActive(0);
    dialog.showModal();
    inputRef.current?.focus();
    if (loadedRef.current) return;
    loadedRef.current = true;
    setStatus("loading");
    getMarkets()
      .then((items) => {
        setMarkets(items);
        setStatus("idle");
      })
      .catch(() => {
        // Let the next open try again.
        loadedRef.current = false;
        setStatus("error");
      });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? "");
      const slash = event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey;
      const commandK = event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey);
      if (!slash && !commandK) return;
      event.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const choose = (market: Market | undefined) => {
    if (!market) return;
    dialogRef.current?.close();
    router.push(`/markets/${market.code}` as Route);
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current) => (current + step + results.length) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(results[active]);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={open}
        aria-haspopup="dialog"
        aria-keyshortcuts="/ Control+K Meta+K"
        className="flex h-7 items-center justify-between gap-3 rounded border border-seam px-2 text-[12px] text-ink/65 hover:border-seam-hi hover:text-ink lg:w-48"
      >
        <span>
          Find<span className="hidden sm:inline"> a market</span>
        </span>
        <span aria-hidden="true" className="hidden text-ink/50 lg:inline">
          /
        </span>
      </button>

      <dialog
        ref={dialogRef}
        aria-label="Find a market"
        onClick={(event) => {
          // A click on the dialog element itself is a click on the backdrop.
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
        className="mx-auto mb-auto mt-[12vh] w-[min(30rem,calc(100vw-2rem))] rounded-lg border border-seam-hi bg-bg p-0 text-ink"
      >
        <div>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="market-finder-results"
            aria-activedescendant={results[active] ? `market-finder-${results[active].code}` : undefined}
            aria-label="Market name or region"
            placeholder="Market name or region"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onInputKeyDown}
            className="h-11 w-full border-b border-seam bg-transparent px-4 text-[16px] text-ink outline-none placeholder:text-ink/50 sm:text-[14px]"
          />
          <ul id="market-finder-results" role="listbox" aria-label="Markets" className="max-h-[50vh] overflow-y-auto py-1">
            {results.map((market, index) => (
              <li
                key={market.code}
                id={`market-finder-${market.code}`}
                role="option"
                aria-selected={index === active}
                ref={(node) => {
                  if (index === active) node?.scrollIntoView({ block: "nearest" });
                }}
                onMouseMove={() => setActive(index)}
                onClick={() => choose(market)}
                className={`flex cursor-pointer items-baseline justify-between gap-4 px-4 py-2 text-[13px] ${
                  index === active ? "bg-ink/10" : ""
                }`}
              >
                <span>{market.name}</span>
                <span className="text-[12px] text-ink/60">{market.region}</span>
              </li>
            ))}
          </ul>
          {results.length === 0 ? (
            <p role="status" className="px-4 pb-4 pt-2 text-[13px] text-ink/65">
              {status === "loading"
                ? "Loading markets…"
                : status === "error"
                  ? "Couldn't load the market list. Close this and try again in a minute."
                  : `No market matches "${query}".`}
            </p>
          ) : null}
        </div>
      </dialog>
    </>
  );
}
