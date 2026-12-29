/**
 * Runs before `next build`. The home page is rendered during the build, and
 * Render's free backend may be asleep, so give it time to wake first.
 *
 * Never fails the build: if the backend stays down, the home page is built
 * without prices and the browser loads them (see app/page.tsx).
 */
const base = process.env.API_INTERNAL_BASE_URL;
const GIVE_UP_MS = 150_000;
const RETRY_MS = 5_000;

if (base && !/localhost|127\.0\.0\.1/.test(base)) {
  const started = Date.now();
  let awake = false;
  while (!awake && Date.now() - started < GIVE_UP_MS) {
    try {
      const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(20_000) });
      awake = response.ok;
    } catch {
      /* still asleep */
    }
    if (!awake) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(awake ? `Backend awake after ${seconds}s.` : `Backend not answering after ${seconds}s; building anyway.`);
}
