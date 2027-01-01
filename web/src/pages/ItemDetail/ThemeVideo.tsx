import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { ONLINE_THEME_VOLUME, themePlayerUrl, YOUTUBE_PLAYER_ORIGIN } from "@/lib/onlineTheme";
import type { OnlineTheme } from "./useOnlineTheme";

const ENDED = 0;

/**
 * The theme's video, playing in the title page's banner. YouTube does not allow
 * its player to run out of sight or under anything else, so the banner gives it
 * a place of its own, and it pauses while the banner is scrolled away.
 */
export default function ThemeVideo({ theme }: { theme: OnlineTheme }) {
  const { videoId, name, loop, progress, stop } = theme;
  const frame = useRef<HTMLIFrameElement>(null);
  // Fixed for this player's life: changing it would start the video over.
  const [src] = useState(() =>
    themePlayerUrl(videoId, loop, window.location.origin, progress.seconds),
  );

  useEffect(() => {
    const send = (func: string, args: unknown[] = []) =>
      frame.current?.contentWindow?.postMessage(
        JSON.stringify({ event: "command", func, args }),
        YOUTUBE_PLAYER_ORIGIN,
      );
    const receive = (event: MessageEvent) => {
      if (event.origin !== YOUTUBE_PLAYER_ORIGIN) return;
      if (event.source !== frame.current?.contentWindow || typeof event.data !== "string") return;
      let message: { event?: string; info?: unknown };
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.event === "onReady") {
        send("setVolume", [ONLINE_THEME_VOLUME]);
      } else if (message.event === "onStateChange" && message.info === ENDED && !loop) {
        stop();
      } else if (message.event === "onError") {
        // Removed, private, or blocked in this country: themes are optional.
        stop();
      } else if (message.event === "infoDelivery") {
        const seconds = (message.info as { currentTime?: unknown } | null)?.currentTime;
        if (typeof seconds === "number") progress.seconds = seconds;
      }
    };
    window.addEventListener("message", receive);

    let away = false;
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            if (!entry || entry.isIntersecting !== away) return;
            away = !away;
            send(away ? "pauseVideo" : "playVideo");
          });
    if (frame.current) observer?.observe(frame.current);
    return () => {
      window.removeEventListener("message", receive);
      observer?.disconnect();
    };
  }, [loop, progress, stop]);

  return (
    <div className="detail-hero-video w-full">
      <iframe
        ref={frame}
        src={src}
        title={`${name} theme`}
        allow="autoplay; encrypted-media"
        referrerPolicy="strict-origin-when-cross-origin"
        className="block aspect-video min-h-[200px] w-full"
        onLoad={() => {
          // YouTube's player starts reporting once it is told someone listens.
          const post = (message: object) =>
            frame.current?.contentWindow?.postMessage(
              JSON.stringify(message),
              YOUTUBE_PLAYER_ORIGIN,
            );
          post({ event: "listening", id: videoId, channel: "widget" });
          for (const event of ["onReady", "onStateChange", "onError"]) {
            post({ event: "command", func: "addEventListener", args: [event] });
          }
        }}
      />
      <button
        type="button"
        onClick={stop}
        className="text-muted-foreground hover:text-foreground ml-auto flex h-9 items-center gap-1.5 px-1 text-xs"
      >
        <X className="h-3.5 w-3.5" aria-hidden />
        Stop theme
      </button>
    </div>
  );
}
