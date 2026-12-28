import { describe, expect, it } from "vitest";
import {
  buildWatchHref,
  buildWatchPageProps,
  createWatchRouteRequest,
  parseWatchHref,
} from "@/pages/watchRouteHelpers";
import type { WatchDetail } from "@/api/types";
import { withoutHidden } from "./notInterested";

describe("withoutHidden", () => {
  it("drops the title and a hidden show's episodes", () => {
    const items = [
      { content_id: "emily" },
      { content_id: "ep", series_id: "emily" },
      { content_id: "film" },
    ];
    expect(withoutHidden(items, new Set(["emily"]))).toEqual([{ content_id: "film" }]);
    expect(withoutHidden(items, new Set())).toBe(items);
  });
});

describe("a channel's playback request", () => {
  it("survives the address bar and saves no progress", () => {
    const request = createWatchRouteRequest({ contentId: "elf", channel: "ch:3", startAt: 1800 });
    expect(parseWatchHref(buildWatchHref(request))?.requestKey).toBe(request.requestKey);
    const item = { title: "Elf", versions: [], subtitles: [], user_data: { position_seconds: 9 } };
    const props = buildWatchPageProps({ request, item: item as unknown as WatchDetail });
    expect(props).toMatchObject({
      initialPosition: 1800,
      forceInitialPosition: true,
      savesProgress: false,
    });
    const normal = buildWatchPageProps({
      request: createWatchRouteRequest({ contentId: "elf" }),
      item: item as unknown as WatchDetail,
    });
    expect(normal).toMatchObject({ initialPosition: 9, savesProgress: true });
  });
});
