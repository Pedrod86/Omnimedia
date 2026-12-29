import { describe, expect, it } from "vitest";
import { cinemaRegion, pickCinemaMovies, pickTrailer } from "./cinema";

const movie = (id: number, release_date: string, popularity = 50, extra = {}) => ({
  id,
  title: `Film ${id}`,
  overview: "",
  backdrop_path: `/${id}.jpg`,
  release_date,
  popularity,
  ...extra,
});

describe("cinema banner", () => {
  const now = new Date(2026, 11, 29, 12);

  it("alternates films that are out with films to come, most popular first", () => {
    const picked = pickCinemaMovies(
      [movie(1, "2026-12-16", 10), movie(2, "2026-12-18", 90), movie(3, "2027-01-01")],
      [movie(4, "2027-01-15"), movie(2, "2027-02-01"), movie(5, "2026-12-29")],
      now,
    );
    expect(picked.map((m) => [m.id, m.inCinemas])).toEqual([
      [2, true],
      [4, false],
      [1, true],
    ]);
  });

  it("leaves out old re-runs, films without artwork and films nobody looks up", () => {
    const picked = pickCinemaMovies(
      [
        movie(1, "1946-12-20"),
        movie(2, "2026-12-18", 50, { backdrop_path: null }),
        movie(3, "2026-12-18", 1),
      ],
      [],
      now,
    );
    expect(picked).toEqual([]);
  });

  it("prefers the official YouTube trailer", () => {
    const video = (key: string, type: string, official = false, site = "YouTube") => ({
      key,
      type,
      official,
      site,
    });
    expect(
      pickTrailer([
        video("v", "Trailer", true, "Vimeo"),
        video("a", "Trailer"),
        video("b", "Trailer", true),
      ]),
    ).toBe("b");
    expect(pickTrailer([video("c", "Clip")])).toBeNull();
  });

  it("uses the browser's country, else the UK", () => {
    expect(cinemaRegion("en-US")).toBe("US");
    expect(cinemaRegion("en")).toBe("GB");
  });
});
