import { useCallback, useEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import { Loader2, Maximize, Pause, Play, Volume2, VolumeX, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import type { TofaClient, TofaCue, TofaStream, TofaTrack } from "@/lib/tofa";
import PlayerClock from "@/player/components/PlayerClock";

const REPORT_EVERY_MS = 10_000;
const NO_SUBTITLES = "off";

export interface TofaPlaying {
  fileId: string;
  title: string;
  start: number;
}

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const minutes = String(Math.floor(s / 60) % 60);
  const rest = String(s % 60).padStart(2, "0");
  return s >= 3600
    ? `${Math.floor(s / 3600)}:${minutes.padStart(2, "0")}:${rest}`
    : `${minutes}:${rest}`;
}

const trackName = (track: TofaTrack, position: number) =>
  [track.language?.toUpperCase(), track.title].filter(Boolean).join(" · ") ||
  `Track ${position + 1}`;

/** Mount with `key={fileId}`: one instance plays one file. */
export default function TofaPlayer({
  client,
  playing,
  onClose,
  onEnded,
}: {
  client: TofaClient;
  playing: TofaPlaying;
  onClose: () => void;
  onEnded: () => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const streamRef = useRef<TofaStream | null>(null);
  // Only the newest open or seek may touch the player.
  const turn = useRef(0);
  const positionRef = useRef(playing.start);
  const [stream, setStream] = useState<TofaStream | null>(null);
  const [position, setPosition] = useState(playing.start);
  const [dragging, setDragging] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState("");
  const [subtitle, setSubtitle] = useState(NO_SUBTITLES);
  const [cues, setCues] = useState<TofaCue[]>([]);

  const attach = useCallback(async (next: TofaStream, mine: number) => {
    const video = videoRef.current;
    if (!video) return;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    streamRef.current = next;
    setStream(next);
    const at = Math.max(0, next.start - next.offset);
    const begin = () => {
      if (at > 0) video.currentTime = at;
      void video.play().catch(() => setPaused(true)); // autoplay may need a tap
    };
    if (next.hls) {
      const { default: HlsPlayer } = await import("hls.js");
      if (mine !== turn.current) return;
      if (HlsPlayer.isSupported()) {
        // The playlist grows while Tofa converts, so it looks live: start at its beginning.
        const hls = new HlsPlayer({ startPosition: at });
        hlsRef.current = hls;
        hls.on(HlsPlayer.Events.MANIFEST_PARSED, () => void video.play().catch(() => undefined));
        hls.on(HlsPlayer.Events.ERROR, (_event, data) => {
          if (data.fatal) setProblem("Tofa stopped sending this title. Try again.");
        });
        hls.loadSource(next.url);
        hls.attachMedia(video);
        return;
      }
    }
    video.addEventListener("loadedmetadata", begin, { once: true });
    video.src = next.url;
  }, []);

  const open = useCallback(
    async (at: number, audioIndex?: number) => {
      const mine = ++turn.current;
      const previous = streamRef.current;
      setLoading(true);
      setProblem("");
      try {
        if (previous) client.report(playing.fileId, previous, at, { last: true });
        streamRef.current = null;
        const next = await client.openStream(playing.fileId, at, audioIndex);
        if (mine !== turn.current) {
          client.report(playing.fileId, next, at, { last: true });
          return;
        }
        await attach(next, mine);
      } catch (error) {
        if (mine !== turn.current) return;
        setLoading(false);
        setProblem(error instanceof Error ? error.message : "This title couldn't be played.");
      }
    },
    [attach, client, playing.fileId],
  );

  useEffect(() => {
    const video = videoRef.current;
    void open(playing.start);
    const save = (last: boolean) => {
      const current = streamRef.current;
      if (current) {
        client.report(playing.fileId, current, positionRef.current, {
          last,
          paused: video?.paused,
        });
      }
    };
    const timer = setInterval(() => {
      if (!video?.paused) save(false);
    }, REPORT_EVERY_MS);
    const leave = () => save(true);
    window.addEventListener("pagehide", leave);
    return () => {
      turn.current += 1;
      clearInterval(timer);
      window.removeEventListener("pagehide", leave);
      leave();
      streamRef.current = null;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      video?.removeAttribute("src");
      video?.load();
    };
    // One mount plays one file from one place; see the `key` note above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function seek(to: number) {
    const video = videoRef.current;
    const current = streamRef.current;
    if (!video || !current) return;
    const local = to - current.offset;
    const loaded = Array.from({ length: video.buffered.length }).some(
      (_, i) => local >= video.buffered.start(i) && local <= video.buffered.end(i) - 1,
    );
    positionRef.current = to;
    setPosition(to);
    if (!current.hls || loaded) {
      video.currentTime = local;
      return;
    }
    const mine = ++turn.current;
    setLoading(true);
    try {
      const next = await client.seekStream(current, to);
      if (mine === turn.current) await attach(next, mine);
    } catch {
      // The server let the old stream go: start a new one there.
      if (mine === turn.current) await open(to, current.audioIndex ?? undefined);
    }
  }

  async function chooseSubtitle(value: string) {
    setSubtitle(value);
    setCues([]);
    const current = streamRef.current;
    if (value === NO_SUBTITLES || !current) return;
    try {
      setCues(await client.subtitle(current, Number(value)));
    } catch {
      setSubtitle(NO_SUBTITLES);
    }
  }

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  }

  const duration = stream?.duration ?? 0;
  const shown = dragging ?? position;
  const caption = cues
    .filter((cue) => position >= cue.start && position < cue.end)
    .map((cue) => cue.text)
    .join("\n");

  return (
    <section aria-label={`Playing ${playing.title}`} className="mx-auto max-w-5xl space-y-3">
      <div
        ref={frameRef}
        className="flex flex-col overflow-hidden rounded-xl bg-black text-white [&:fullscreen]:rounded-none"
      >
        <div className="relative aspect-video min-h-0 w-full flex-1">
          <PlayerClock />
          <video
            ref={videoRef}
            playsInline
            aria-label={playing.title}
            className="h-full w-full"
            onClick={togglePlay}
            onPlaying={() => {
              setLoading(false);
              setPaused(false);
            }}
            onWaiting={() => setLoading(true)}
            onCanPlay={() => setLoading(false)}
            onPause={(event) => {
              setPaused(true);
              const current = streamRef.current;
              if (current && !event.currentTarget.ended) {
                client.report(playing.fileId, current, positionRef.current, { paused: true });
              }
            }}
            onTimeUpdate={(event) => {
              const current = streamRef.current;
              if (!current || event.currentTarget.readyState < 2) return;
              positionRef.current = current.offset + event.currentTarget.currentTime;
              setPosition(positionRef.current);
            }}
            onEnded={() => {
              const current = streamRef.current;
              if (!current) return;
              client.report(playing.fileId, current, positionRef.current, {
                ended: true,
                last: true,
              });
              streamRef.current = null;
              onEnded();
            }}
            onError={() => {
              if (streamRef.current && !hlsRef.current) {
                setLoading(false);
                setProblem("This browser couldn't play the stream.");
              }
            }}
          />
          {caption && (
            <p className="pointer-events-none absolute inset-x-6 bottom-6 text-center text-lg font-medium whitespace-pre-line [text-shadow:0_0_4px_#000,0_1px_3px_#000]">
              {caption}
            </p>
          )}
          {loading && !problem && (
            <div
              role="status"
              className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40"
            >
              <Loader2 className="h-8 w-8 animate-spin" aria-hidden="true" />
              <span className="sr-only">Loading {playing.title}</span>
            </div>
          )}
          {problem && (
            <div
              role="alert"
              className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/85 px-6 text-center text-sm"
            >
              <p className="max-w-sm">{problem}</p>
              <Button variant="secondary" onClick={() => void open(positionRef.current)}>
                Try again
              </Button>
            </div>
          )}
        </div>
        <div className="flex items-center gap-3 px-3 py-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={togglePlay}
            aria-label={paused ? "Play" : "Pause"}
          >
            {paused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}
          </Button>
          <span className="text-xs tabular-nums">{clock(shown)}</span>
          <Slider
            thumbLabels={["Position"]}
            min={0}
            max={Math.max(1, Math.floor(duration))}
            step={1}
            value={[Math.min(shown, Math.max(1, duration))]}
            disabled={!duration}
            onValueChange={([value]) => setDragging(value ?? 0)}
            onValueCommit={([value]) => {
              setDragging(null);
              void seek(value ?? 0);
            }}
          />
          <span className="text-xs tabular-nums">{clock(duration)}</span>
          <Button
            variant="ghost"
            size="icon"
            aria-label={muted ? "Turn sound on" : "Mute"}
            onClick={() => {
              const video = videoRef.current;
              if (!video) return;
              video.muted = !video.muted;
              setMuted(video.muted);
            }}
          >
            {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Full screen"
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void frameRef.current?.requestFullscreen?.().catch(() => undefined);
            }}
          >
            <Maximize className="h-5 w-5" />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">{playing.title}</h2>
        {stream && stream.audio.length > 1 && (
          <Select
            value={stream.audioIndex === null ? "" : String(stream.audioIndex)}
            onValueChange={(value) => void open(positionRef.current, Number(value))}
          >
            <SelectTrigger className="w-44" aria-label="Audio">
              <SelectValue placeholder="Audio" />
            </SelectTrigger>
            <SelectContent>
              {stream.audio.map((track, i) => (
                <SelectItem key={track.index} value={String(track.index)}>
                  {trackName(track, i)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {stream && stream.subtitles.length > 0 && (
          <Select value={subtitle} onValueChange={(value) => void chooseSubtitle(value)}>
            <SelectTrigger className="w-44" aria-label="Subtitles">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_SUBTITLES}>No subtitles</SelectItem>
              {stream.subtitles.map((track, i) => (
                <SelectItem key={track.index} value={String(track.index)}>
                  {trackName(track, i)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Button variant="outline" size="sm" onClick={onClose}>
          <X className="mr-1 h-4 w-4" aria-hidden="true" />
          Stop
        </Button>
      </div>
    </section>
  );
}
