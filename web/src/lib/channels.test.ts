import { describe, expect, it } from "vitest";
import {
  airingAt,
  airings,
  arrange,
  channelPlace,
  nextOnChannel,
  refreshed,
  type Channel,
  type ChannelProgramme,
} from "./channels";

const p = (contentId: string, seconds: number, seriesTitle?: string): ChannelProgramme => ({
  contentId,
  title: contentId,
  seconds,
  seriesTitle,
});
const channel: Channel = {
  id: "c1",
  name: "Christmas",
  kind: "collection",
  ref: "x",
  anchor: 1000,
  programmes: [p("a", 100), p("b", 200), p("c", 300)],
  checkedAt: 0,
};

describe("My Channels", () => {
  it("follows the clock and loops, without gaps", () => {
    expect(airingAt(channel, 1000)?.programme.contentId).toBe("a");
    const time = 1000 + 600 * 50 + 250;
    expect(airingAt(channel, time)).toMatchObject({ index: 1, start: time - 150 });
    expect(airingAt(channel, 999)?.programme.contentId).toBe("c");
    expect(airingAt({ ...channel, programmes: [] }, 5)).toBeUndefined();
    const guide = airings(channel, 1050, 5000);
    guide.slice(1).forEach((airing, i) => expect(airing.start).toBe(guide[i]!.stop));
  });

  it("keeps what is on when new titles arrive", () => {
    const now = 1750;
    const fresh = refreshed(channel, [p("n", 500), p("c", 300), p("b", 200), p("a", 100)], now);
    expect(airingAt(fresh, now)?.programme.contentId).toBe("b");
    expect(airingAt(fresh, now)?.start).toBe(airingAt(channel, now)?.start);
    expect(refreshed(channel, [...channel.programmes].reverse(), now).programmes).toEqual(
      channel.programmes,
    );
  });

  it("mixes sources but keeps episodes in order", () => {
    const show = Array.from({ length: 30 }, (_, i) => p(`e${i}`, 60, "Show"));
    const mixed = arrange([show, [p("m1", 1)], [p("m2", 1)]], "seed");
    expect(mixed).toHaveLength(32);
    expect(mixed.filter((x) => x.seriesTitle)).toEqual(show);
    expect(arrange([show], "seed")).toEqual(show);
  });

  it("knows what plays next, round the loop", () => {
    expect(nextOnChannel([channel], channelPlace(channel, 2))).toEqual({
      contentId: "a",
      place: "c1:0",
    });
    expect(nextOnChannel([], "c1:0")).toBeNull();
  });
});
