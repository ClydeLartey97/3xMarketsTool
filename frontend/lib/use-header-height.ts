"use client";

import { useEffect, useState } from "react";

/** Height of the sticky app header (it grows a second nav row on phones). */
export function useHeaderHeight(fallback = 44): number {
  const [height, setHeight] = useState(fallback);
  useEffect(() => {
    const header = document.querySelector("header");
    if (!header) return;
    const update = () => setHeight(header.getBoundingClientRect().height);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  return height;
}
