import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Search, Star, Tv, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useLiveTVCapabilities,
  useLiveTVChannels,
  useLiveTVGroups,
  useLiveTVGuide,
  useToggleLiveTVFavorite,
  type LiveTVChannel,
  type LiveTVProgram,
} from "@/hooks/queries/liveTV";
import { useDebounce } from "@/hooks/useDebounce";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { useIsActingAdmin } from "@/hooks/useIsActingAdmin";
import { formatTime } from "@/lib/datetime";
import { cn } from "@/lib/utils";
import LiveTVPlayer from "./LiveTVPlayer";

const ALL_GROUPS = "__all__";

function progress(program: LiveTVProgram): number {
  const start = Date.parse(program.starts_at);
  const end = Date.parse(program.ends_at);
  return Math.min(100, Math.max(0, ((Date.now() - start) / (end - start)) * 100));
}

export default function LiveTV() {
  useDocumentTitle("Live TV");
  const isAdmin = useIsActingAdmin();
  const capabilities = useLiveTVCapabilities();
  const restricted = capabilities.data?.restricted === true;
  const available = capabilities.data?.has_channels === true && !restricted;
  const [params, setParams] = useSearchParams();
  const group = params.get("group") ?? "";
  const favorites = params.get("favorites") === "1";
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounce(search.trim(), 300);
  const [playing, setPlaying] = useState<LiveTVChannel | null>(null);
  const groups = useLiveTVGroups(available);
  const list = useLiveTVChannels({ group, search: debouncedSearch, favorites }, available);
  const favorite = useToggleLiveTVFavorite();

  // Channel rows carry the refreshed program; fall back to the clicked one
  // when a filter has removed the row.
  const current = playing
    ? (list.channels.find((channel) => channel.id === playing.id) ?? playing)
    : null;

  function setFilter(key: string, value: string) {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  }

  function play(channel: LiveTVChannel) {
    setPlaying(channel);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  if (capabilities.isPending) {
    return (
      <div className="space-y-4 p-4 sm:p-8" aria-busy="true">
        <Skeleton className="h-9 w-40" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!available) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 py-24 text-center">
        <Tv className="text-muted-foreground h-10 w-10" aria-hidden="true" />
        <h1 className="text-2xl font-semibold tracking-tight">Live TV</h1>
        <p className="text-muted-foreground text-sm">
          {capabilities.isError
            ? "Live TV couldn't be loaded."
            : restricted
              ? "Live TV isn't available on profiles with a content limit, because channels don't carry reliable age ratings."
              : isAdmin
                ? "Add an M3U playlist or Xtream Codes login to start watching."
                : "No channels have been set up yet."}
        </p>
        {capabilities.isError ? (
          <Button onClick={() => void capabilities.refetch()}>Try again</Button>
        ) : isAdmin && !restricted ? (
          <Button asChild>
            <Link to="/admin/settings/live-tv">Add a provider</Link>
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 sm:p-8">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Live TV</h1>

      {current && (
        <section aria-label="Now playing" className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_1fr]">
          <div className="space-y-3">
            <LiveTVPlayer key={current.id} channelId={current.id} title={current.name} />
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="truncate text-lg font-semibold">{current.name}</h2>
                {current.now && (
                  <p className="text-muted-foreground truncate text-sm">{current.now.title}</p>
                )}
              </div>
              <Button variant="outline" size="sm" onClick={() => setPlaying(null)}>
                <X className="mr-1 h-4 w-4" aria-hidden="true" />
                Stop
              </Button>
            </div>
          </div>
          <ChannelGuide channelId={current.id} />
        </section>
      )}

      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-48 flex-1 sm:max-w-sm">
          <Search
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={search}
            maxLength={200}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search channels"
            aria-label="Search channels"
            className="pl-9"
          />
        </div>
        <Select
          value={group || ALL_GROUPS}
          onValueChange={(value) => setFilter("group", value === ALL_GROUPS ? "" : value)}
        >
          <SelectTrigger className="w-full sm:w-64" aria-label="Channel group">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_GROUPS}>All groups</SelectItem>
            {groups.data?.items
              .filter((item) => item.name !== "")
              .map((item) => (
                <SelectItem key={item.name} value={item.name}>
                  {item.name} ({item.channel_count})
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
        <Button
          variant={favorites ? "default" : "outline"}
          aria-pressed={favorites}
          onClick={() => setFilter("favorites", favorites ? "" : "1")}
        >
          <Star className={cn("mr-1.5 h-4 w-4", favorites && "fill-current")} aria-hidden="true" />
          Favorites
        </Button>
      </div>

      {list.isPending ? (
        <Skeleton className="h-96 w-full" />
      ) : list.isError ? (
        <div role="alert" className="space-y-3 text-sm">
          <p>Channels couldn't be loaded.</p>
          <Button onClick={() => void list.refetch()}>Try again</Button>
        </div>
      ) : list.channels.length === 0 ? (
        <p className="text-muted-foreground py-12 text-center text-sm">
          {favorites && !search && !group
            ? "No favorites yet. Tap the star next to a channel to keep it here."
            : "No channels match."}
        </p>
      ) : (
        <ul className="border-border divide-border divide-y overflow-hidden rounded-xl border">
          {list.channels.map((channel) => (
            <ChannelRow
              key={channel.id}
              channel={channel}
              active={channel.id === current?.id}
              onPlay={() => play(channel)}
              onFavorite={() => favorite.mutate({ id: channel.id, favorite: !channel.favorite })}
            />
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <div className="flex justify-center">
          <Button
            variant="outline"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? "Loading…" : "Show more channels"}
          </Button>
        </div>
      )}
    </div>
  );
}

function ChannelRow({
  channel,
  active,
  onPlay,
  onFavorite,
}: {
  channel: LiveTVChannel;
  active: boolean;
  onPlay: () => void;
  onFavorite: () => void;
}) {
  return (
    <li className={cn("flex items-center", active && "bg-accent")}>
      <button
        type="button"
        onClick={onPlay}
        aria-current={active ? "true" : undefined}
        className="hover:bg-accent/60 focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-4 px-4 py-3 text-left focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
      >
        <ChannelLogo url={channel.logo_url} />
        <span className="min-w-0 flex-1 sm:max-w-64">
          <span className="block truncate text-sm font-medium">{channel.name}</span>
          <span className="text-muted-foreground block truncate text-xs">
            {channel.now ? (
              <span className="sm:hidden">{channel.now.title}</span>
            ) : (
              <span className="sm:hidden">{channel.group}</span>
            )}
            <span className="hidden sm:inline">
              {[channel.number, channel.group].filter(Boolean).join(" · ")}
            </span>
          </span>
        </span>
        <span className="hidden min-w-0 flex-1 sm:block">
          {channel.now && (
            <>
              <span className="block truncate text-sm">{channel.now.title}</span>
              <span className="bg-muted mt-1.5 block h-1 max-w-72 overflow-hidden rounded-full">
                <span
                  className="bg-primary block h-full"
                  style={{ width: `${progress(channel.now)}%` }}
                />
              </span>
            </>
          )}
        </span>
        <span className="text-muted-foreground hidden min-w-0 flex-1 truncate text-xs lg:block">
          {channel.next && `${formatTime(channel.next.starts_at)} ${channel.next.title}`}
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon"
        className="mr-2 h-11 w-11 shrink-0"
        aria-pressed={channel.favorite}
        aria-label={`${channel.favorite ? "Remove" : "Add"} ${channel.name} ${channel.favorite ? "from" : "to"} favorites`}
        onClick={onFavorite}
      >
        <Star className={cn("h-4 w-4", channel.favorite && "text-primary fill-current")} />
      </Button>
    </li>
  );
}

function ChannelLogo({ url }: { url?: string }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  return (
    <span className="bg-muted flex h-10 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md p-1">
      {url && failedUrl !== url ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(url)}
          className="max-h-full max-w-full object-contain"
        />
      ) : (
        <Tv className="text-muted-foreground h-4 w-4" aria-hidden="true" />
      )}
    </span>
  );
}

function ChannelGuide({ channelId }: { channelId: string }) {
  const guide = useLiveTVGuide(channelId);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const programs = guide.data?.items.filter((item) => Date.parse(item.ends_at) > now) ?? [];

  return (
    <div className="border-border flex max-h-56 min-h-0 flex-col rounded-xl border lg:max-h-[28rem]">
      <h3 className="border-border border-b px-4 py-3 text-sm font-semibold">TV guide</h3>
      {guide.isPending ? (
        <Skeleton className="m-4 h-32" />
      ) : programs.length === 0 ? (
        <p className="text-muted-foreground px-4 py-6 text-sm">
          {guide.isError ? "The guide couldn't be loaded." : "No guide for this channel."}
        </p>
      ) : (
        <ol className="divide-border divide-y overflow-y-auto">
          {programs.map((program) => {
            const on = Date.parse(program.starts_at) <= now;
            return (
              <li key={program.starts_at} className={cn("px-4 py-3", on && "bg-accent/60")}>
                <p className="text-muted-foreground text-xs">
                  {formatTime(program.starts_at)}
                  {on && <span className="text-primary ml-2 font-semibold">On now</span>}
                </p>
                <p className="text-sm font-medium">{program.title}</p>
                {program.description && (
                  <p className="text-muted-foreground mt-0.5 line-clamp-3 text-xs">
                    {program.description}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
