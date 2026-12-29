import { useEffect, useState } from "react";
import { formatTime } from "@/lib/datetime";
import { usePlayerClock } from "@/lib/playerClock";

/** The time of day over the picture (Settings › Playback › Show a clock). */
export default function PlayerClock() {
  const enabled = usePlayerClock();
  return enabled ? <Clock /> : null;
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer = 0;
    // Ticks as the minute changes rather than up to a minute late.
    const tick = () => {
      setNow(new Date());
      timer = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    };
    timer = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <time
      aria-label="Current time"
      className="pointer-events-none absolute top-[max(1.25rem,env(safe-area-inset-top))] right-[max(1.25rem,env(safe-area-inset-right))] z-30 text-lg font-semibold text-white/90 tabular-nums [text-shadow:0_1px_4px_rgb(0_0_0/0.9)] sm:text-xl"
    >
      {formatTime(now)}
    </time>
  );
}
