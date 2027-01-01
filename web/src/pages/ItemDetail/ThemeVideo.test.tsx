import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ItemDetail } from "@/api/types";
import { themePlayerUrl, themeVideoId, YOUTUBE_PLAYER_ORIGIN } from "@/lib/onlineTheme";
import { THEME_MUSIC_INTERRUPT_EVENT } from "@/lib/themeMusic";
import ThemeVideo from "./ThemeVideo";
import { useOnlineTheme } from "./useOnlineTheme";

const state = vi.hoisted(() => ({ value: false, source: "default", series: undefined as unknown }));
vi.mock("@/hooks/useAuth", () => ({ useOptionalAuth: () => null }));
vi.mock("@/hooks/queries/settingValues", () => ({
  useEffectiveSettings: () => ({
    data: { "ui.theme_music_enabled": { value: state.value, source: state.source } },
  }),
}));
vi.mock("@/hooks/queries/catalogRead", () => ({
  useCatalogItemDetail: (id?: string) => ({ data: id ? state.series : undefined }),
}));

const VIDEO = "ilfYnhXD-bE";
const lookup = vi.fn();
const film = { type: "movie", title: "Inception", tmdb_id: "27205" } as ItemDetail;
const show = { type: "series", title: "Breaking Bad", tmdb_id: "1396" } as ItemDetail;
const episode = {
  type: "episode",
  title: "Pilot",
  tmdb_id: "62085",
  series_id: "s1",
} as ItemDetail;

beforeEach(() => {
  Object.assign(state, { value: false, source: "default", series: show });
  lookup.mockReset().mockImplementation(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ youtube_theme_url: `https://www.youtube.com/watch?v=${VIDEO}` }),
  }));
  vi.stubGlobal("fetch", lookup);
});
afterEach(() => vi.unstubAllGlobals());

function Banner({ item, loading }: { item: ItemDetail | undefined; loading: boolean }) {
  const theme = useOnlineTheme(item, loading, undefined);
  return theme && <ThemeVideo key={theme.videoId} theme={theme} />;
}

function open(item: ItemDetail | undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (next: ItemDetail | undefined, loading = false) => (
    <QueryClientProvider client={client}>
      <Banner item={next} loading={loading} />
    </QueryClientProvider>
  );
  const view = render(tree(item));
  return (next: ItemDetail | undefined, loading?: boolean) => view.rerender(tree(next, loading));
}
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))));

it("plays a film's theme by its TMDB ID, and closes", async () => {
  open(film);
  const frame = await screen.findByTitle("Inception theme");
  expect(frame.getAttribute("src")).toContain(`${YOUTUBE_PLAYER_ORIGIN}/embed/${VIDEO}?`);
  expect(lookup.mock.calls[0]![0]).toMatch(/\/movies\/themoviedb\/27205\.json$/);
  fireEvent.click(screen.getByRole("button", { name: "Stop theme" }));
  expect(screen.queryByTitle("Inception theme")).not.toBeInTheDocument();
});

it("keeps a show's player while its episode loads, and never uses the episode's own ID", async () => {
  const go = open(show);
  const frame = await screen.findByTitle("Breaking Bad theme");
  go(undefined, true);
  go(episode);
  expect(screen.getByTitle("Breaking Bad theme")).toBe(frame);
  expect(lookup).toHaveBeenCalledTimes(1);
});

it("stays silent when turned off, when the title has its own theme, and when none is listed", async () => {
  state.source = "profile";
  const go = open(film);
  await settle();
  expect(lookup).not.toHaveBeenCalled();

  state.source = "default";
  go({ ...film, themes: { owner_id: "m", items: [{ id: "1" }] } } as ItemDetail);
  await settle();
  expect(lookup).not.toHaveBeenCalled();

  lookup.mockResolvedValue({ ok: false, status: 404 });
  go({ ...film });
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
  await settle();
  expect(screen.queryByTitle("Inception theme")).not.toBeInTheDocument();
});

it("stops for a trailer and when YouTube reports the end, but not for other windows", async () => {
  const go = open(film);
  const frame = (await screen.findByTitle("Inception theme")) as HTMLIFrameElement;
  const ended = JSON.stringify({ event: "onStateChange", info: 0 });
  act(
    () =>
      void window.dispatchEvent(
        new MessageEvent("message", { data: ended, origin: "https://example.com" }),
      ),
  );
  expect(screen.getByTitle("Inception theme")).toBeInTheDocument();
  act(
    () =>
      void window.dispatchEvent(
        new MessageEvent("message", {
          data: ended,
          origin: YOUTUBE_PLAYER_ORIGIN,
          source: frame.contentWindow,
        }),
      ),
  );
  expect(screen.queryByTitle("Inception theme")).not.toBeInTheDocument();

  lookup.mockImplementation(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ youtube_theme_url: "https://youtu.be/RxabLA7UQ9k" }),
  }));
  go(show);
  await screen.findByTitle("Breaking Bad theme");
  act(() => void document.dispatchEvent(new Event(THEME_MUSIC_INTERRUPT_EVENT)));
  expect(screen.queryByTitle("Breaking Bad theme")).not.toBeInTheDocument();
});

it("skips videos YouTube would refuse and links that are not YouTube's", () => {
  const youtube_theme_url = `https://www.youtube.com/watch?v=${VIDEO}`;
  expect(themeVideoId({ youtube_theme_url })).toBe(VIDEO);
  expect(
    themeVideoId({ youtube_theme_url, youtube_theme_availability: { embeddable: false } }),
  ).toBeNull();
  expect(
    themeVideoId({ youtube_theme_url, youtube_theme_availability: { status: "unavailable" } }),
  ).toBeNull();
  expect(themeVideoId({ youtube_theme_url: "https://example.com/theme.mp3" })).toBeNull();
  const url = themePlayerUrl(VIDEO, true, "https://tv.example", 12.7);
  expect(url).toContain(`start=12&loop=1&playlist=${VIDEO}`);
  expect(url).toContain("controls=0");
});
