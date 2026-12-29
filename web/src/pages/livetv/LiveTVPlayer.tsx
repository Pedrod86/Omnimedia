import { useEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import { Loader2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { openLiveTVStream } from "@/hooks/queries/liveTV";
import PlayerClock from "@/player/components/PlayerClock";

// A live source that drops usually returns within seconds. Each retry asks for
// a new stream link, which also covers a link that expired mid-watch.
const MAX_RETRIES = 4;

interface LiveTVPlayerProps {
  channelId: string;
  title: string;
}

/** Mount with `key={channelId}`: one instance plays one channel. */
export default function LiveTVPlayer({ channelId, title }: LiveTVPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"loading" | "playing" | "failed">("loading");
  const [problem, setProblem] = useState("");

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let disposed = false;
    let hls: Hls | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;

    const teardown = () => {
      hls?.destroy();
      hls = null;
      video.removeAttribute("src");
      video.load();
    };

    const fail = (reason: string) => {
      if (disposed) return;
      teardown();
      if (retries >= MAX_RETRIES) {
        setProblem(reason);
        setState("failed");
        return;
      }
      retries += 1;
      setState("loading");
      retryTimer = setTimeout(() => void start(), retries * 1_500);
    };

    const start = async () => {
      let url: string;
      try {
        url = await openLiveTVStream(channelId);
      } catch (error) {
        fail(error instanceof Error ? error.message : "This channel could not be opened.");
        return;
      }
      if (disposed) return;
      const { default: HlsPlayer } = await import("hls.js");
      if (disposed) return;
      const play = () => void video.play().catch(() => undefined); // autoplay may need a tap
      if (!HlsPlayer.isSupported()) {
        video.src = url;
        play();
        return;
      }
      hls = new HlsPlayer({
        liveSyncDurationCount: 2,
        // The first playlist request waits for the channel to start.
        manifestLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 35_000,
            maxLoadTimeMs: 40_000,
            timeoutRetry: null,
            errorRetry: null,
          },
        },
      });
      hls.on(HlsPlayer.Events.MANIFEST_PARSED, play);
      hls.on(HlsPlayer.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === HlsPlayer.ErrorTypes.MEDIA_ERROR && retries === 0) {
          retries += 1;
          hls?.recoverMediaError();
          return;
        }
        fail(
          data.response?.code === 409
            ? "Every stream this provider allows is in use. Try again when someone stops watching."
            : "This channel isn't sending video right now.",
        );
      });
      hls.loadSource(url);
      hls.attachMedia(video);
    };

    const onPlaying = () => {
      retries = 0;
      setState("playing");
    };
    const onNativeError = () => {
      if (!hls && video.hasAttribute("src")) fail("This channel isn't sending video right now.");
    };
    video.addEventListener("playing", onPlaying);
    video.addEventListener("error", onNativeError);
    void start();

    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("error", onNativeError);
      teardown();
    };
  }, [channelId, attempt]);

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
      <PlayerClock />
      <video
        ref={videoRef}
        controls
        autoPlay
        playsInline
        aria-label={title}
        className="h-full w-full"
      />
      {state === "loading" && (
        <div
          role="status"
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 text-sm text-white"
        >
          <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" />
          Starting {title}…
        </div>
      )}
      {state === "failed" && (
        <div
          role="alert"
          className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/85 px-6 text-center text-sm text-white"
        >
          <p className="max-w-sm">{problem}</p>
          <Button
            variant="secondary"
            onClick={() => {
              setState("loading");
              setAttempt((value) => value + 1);
            }}
          >
            <RotateCw className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}
