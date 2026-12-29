import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectTofa,
  isSignedOut,
  parseVtt,
  readTofaSession,
  streamClock,
  TOFA_CLOUD,
  TofaClient,
} from "./tofa";

const HOME = "http://192.168.1.20:8080";
const AWAY = "https://home.example";
const fetched = vi.fn<(url: string, init: RequestInit) => Response>();

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const auth = (init: RequestInit) =>
  (init.headers as Record<string, string> | undefined)?.Authorization;

function save(change = {}) {
  const session = {
    serverId: "s1",
    serverName: "Living Room",
    base: AWAY,
    urls: [AWAY],
    access: "old",
    refresh: "r1",
    expiresAt: Date.now() + 30 * 86_400_000,
    lifeMs: 30 * 86_400_000,
    profile: { id: "p1", name: "Alex", is_locked: false },
    ...change,
  };
  localStorage.setItem("omnimedia_tofa_me", JSON.stringify(session));
}

beforeEach(() => {
  localStorage.clear();
  fetched.mockReset();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => fetched(url, init));
});

describe("Tofa sign-in", () => {
  it("never sends the sign-in to another device at the server's home address", async () => {
    fetched.mockImplementation((url) => {
      if (url.endsWith("/connection-info")) return reply({ candidates: [] });
      if (url.endsWith("/server-session")) {
        return reply({ access_token: "a1", refresh_token: "r1", expires_in: 3600 });
      }
      if (url === `${HOME}/api/v1/auth/status`) return reply({ server_id: "another" });
      if (url === `${AWAY}/api/v1/auth/status`) return reply({ server_id: "s1" });
      if (url === `${AWAY}/api/v1/profiles`) return reply([]);
      return reply({ error: "server_offline" }, 503);
    });
    const connection = { local_ip: "192.168.1.20", port: 8080 };
    await connectTofa("me", { id: "s1", connect_url: AWAY, connection }, "account");

    expect(readTofaSession("me")?.base).toBe(AWAY);
    const toHome = fetched.mock.calls.filter(([url]) => url.startsWith(HOME));
    expect(toHome).toHaveLength(1);
    expect(auth(toHome[0]![1])).toBeUndefined();
  });

  it("renews once for several refused calls, and keeps the new refresh token", async () => {
    save();
    fetched.mockImplementation((url, init) => {
      if (url === `${TOFA_CLOUD}/servers/s1/device-token/refresh`) {
        return reply({ access_token: "new", refresh_token: "r2", expires_in: 3600 });
      }
      return auth(init) === "Bearer new" ? reply([]) : reply({ error: "unauthorized" }, 401);
    });
    const client = new TofaClient("me");
    await client.libraries();
    await client.continueWatching();

    expect(fetched.mock.calls.filter(([url]) => url.includes("refresh"))).toHaveLength(1);
    expect(readTofaSession("me")).toMatchObject({ access: "new", refresh: "r2" });
  });

  it("forgets a sign-in that Tofa has ended", async () => {
    save();
    fetched.mockImplementation(() => reply({ error: "invalid_refresh_token" }, 401));
    const error = await new TofaClient("me").libraries().catch((e: unknown) => e);
    expect(isSignedOut(error)).toBe(true);
    expect(readTofaSession("me")).toBeNull();
  });

  it("asks for the PIN again instead of signing out when a profile locks", async () => {
    save({ profile: { id: "p2", name: "Sam", is_locked: true } });
    fetched.mockImplementation(() => reply({ error: "unauthorized" }, 401));
    await expect(new TofaClient("me").libraries()).rejects.toMatchObject({
      code: "profile_locked",
    });
    expect(readTofaSession("me")).not.toBeNull();
  });
});

describe("Tofa playback", () => {
  it("maps a converted stream's clock onto the title", () => {
    expect(streamClock(200_000_000)).toEqual({ offset: 20, start: 20 });
    const generation = { stream_start_content_ticks: 0, initial_player_seek_ticks: 250_000_000 };
    expect(streamClock(0, { ...generation, player_clock_basis: "content" })).toEqual({
      offset: 0,
      start: 25,
    });
  });

  it("reads subtitle cues as plain text", () => {
    const vtt = "WEBVTT\r\n\r\n1\r\n01:00.500 --> 01:02.000 line:90%\r\n<i>Hi &amp; bye</i>\r\n";
    expect(parseVtt(vtt)).toEqual([{ start: 60.5, end: 62, text: "Hi & bye" }]);
  });
});
