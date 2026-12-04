/** One in-flight request per visible subscription. Hidden tabs abort immediately;
 * resume refreshes without mutating filters, pagination or component identity. */
export function visibleRefresh(load: (signal: AbortSignal, initial: boolean) => Promise<void>, interval = 60_000) {
  let stopped = false, initial = true, controller: AbortController | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    if (stopped || document.visibilityState !== 'visible' || controller) return;
    const current = new AbortController(); controller = current;
    try { await load(current.signal, initial); if (!current.signal.aborted) initial = false; }
    catch { /* consumers retain last good view and expose their own error state */ }
    finally { if (controller === current) controller = undefined; if (!stopped && document.visibilityState === 'visible' && !controller) timer = setTimeout(() => void run(), interval); }
  };
  const visibility = () => {
    clearTimeout(timer);
    if (document.visibilityState !== 'visible') { controller?.abort(); }
    else void run();
  };
  document.addEventListener('visibilitychange', visibility); void run();
  return () => { stopped = true; clearTimeout(timer); controller?.abort(); document.removeEventListener('visibilitychange', visibility); };
}
