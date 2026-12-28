import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeChannels, type Channel } from "@/lib/channels";

const mocks = vi.hoisted(() => ({ startPlayback: vi.fn(), versions: vi.fn() }));

vi.mock("@/hooks/useCurrentProfile", () => ({
  useCurrentProfile: () => ({ profile: { id: "p1", name: "Pete" } }),
}));
vi.mock("@/hooks/queries/collections", () => ({
  useCollections: () => ({ data: [{ id: "c", name: "Christmas movies" }], isLoading: false }),
}));
vi.mock("@/playback/watchPlaybackContext", () => ({
  useWatchPlaybackController: () => ({ startPlayback: mocks.startPlayback }),
}));
vi.mock("@/hooks/queries/catalogRead", () => ({ fetchCatalogItemVersions: mocks.versions }));
vi.mock("./channelSources", () => ({
  loadProgrammes: () =>
    Promise.resolve([
      { contentId: "elf", title: "Elf", seconds: 6000 },
      { contentId: "alone", title: "Home Alone", seconds: 6000 },
    ]),
  searchChoices: vi.fn(),
}));

import ChannelsPage from "./ChannelsPage";

const now = () => Math.floor(Date.now() / 1000);

describe("ChannelsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    writeChannels("p1", { enabled: false, channels: [] });
  });

  it("is off until turned on, then makes a channel from a folder", async () => {
    render(<ChannelsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Turn on My Channels/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Christmas movies" }));
    await screen.findByRole("button", { name: "Edit Christmas movies" });
    expect(screen.getAllByRole("button", { name: /on now/ })).toHaveLength(1);
  });

  it("drops into the middle, or starts over", async () => {
    const channel: Channel = {
      id: "ch",
      name: "Christmas",
      kind: "collection",
      ref: "c",
      anchor: now() - 1800,
      checkedAt: now(),
      programmes: [
        { contentId: "elf", title: "Elf", seconds: 6000 },
        { contentId: "alone", title: "Home Alone", seconds: 6000 },
      ],
    };
    writeChannels("p1", { enabled: true, channels: [channel] });
    mocks.versions.mockResolvedValue([{ duration: 5900 }]);
    render(<ChannelsPage />);

    fireEvent.click(screen.getByRole("button", { name: /^Elf.*on now/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Watch now/ }));
    await waitFor(() => expect(mocks.startPlayback).toHaveBeenCalledTimes(1));
    const [request] = mocks.startPlayback.mock.calls[0]!;
    expect(request).toMatchObject({ contentId: "elf", channel: "ch:0", returnHref: "/channels" });
    expect(request.startAt).toBeGreaterThanOrEqual(1799);

    fireEvent.click(screen.getByRole("button", { name: /^Elf.*on now/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Start over/ }));
    await waitFor(() => expect(mocks.startPlayback).toHaveBeenCalledTimes(2));
    expect(mocks.startPlayback.mock.calls[1]![0]).toMatchObject({ channel: "ch:0", startAt: 0 });
  });
});
