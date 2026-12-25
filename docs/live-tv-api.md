# Live TV API

Omnimedia imports channels and guides from M3U playlists and Xtream Codes
providers, and relays channels to viewers as HLS. The code is in
`internal/livetv`; the operations are in `internal/apiv2/live_tv.go`. The
OpenAPI document is the authority for request and response shapes.

## Viewers

All operations are profile-scoped under `/api/v2/live-tv`.

| Operation | Purpose |
| --- | --- |
| `GET /capabilities` | `has_channels` says whether to show live TV; `restricted` says this profile may not use it |
| `GET /groups` | Channel groups in provider order |
| `GET /channels` | Channels with what is on now and next; filters: `group`, `search`, `favorites` |
| `GET /channels/{id}/guide` | The next 24 hours |
| `PUT`, `DELETE /channels/{id}/favorite` | The current profile's favorites |
| `POST /channels/{id}/stream` | Returns the HLS `url` to play |

Profiles with a content rating or advisory-age limit are refused. Channels and
guides carry no dependable ratings, so there is nothing to filter by.

The stream `url` carries a four-hour ticket for one channel and needs no other
headers. When it expires, ask for another. When changing channel, send the old
`url` as `replaces` so its provider connection is free at once; otherwise it is
held for about 12 seconds.

## Administrators

`/api/v2/admin/live-tv/providers` lists, creates, updates, deletes, tests, and
refreshes providers. Responses never contain addresses, usernames, or passwords;
`host` identifies the server. Omit a member from `PATCH` to keep it.

## Invariants

- Provider addresses and logins, and playlist stream URLs, are encrypted at rest
  and bound to their row. Errors and logs must not repeat them.
- A provider's playlist may point at private addresses only when the provider
  itself is on the local network. Link-local and metadata addresses are always
  refused. ffmpeg resolves the stream address itself, so this check does not
  cover redirects made during playback.
- A channel keeps its id across refreshes, because favorites refer to it.
- An import that returns no channels changes nothing. A guide that fails to
  import keeps the previous guide.
- One node imports a provider at a time, through a claim on its row.
- One ffmpeg serves every viewer of a channel. It copies H.264 video and
  converts anything else, choosing from the one connection it already holds: a
  separate probe would use a second connection on the subscription.

## Limits

- Streams and `max_streams` belong to one API node. With several nodes behind a
  load balancer, route a client's `/api/v2/live-tv/channels/*/hls/` requests to
  one node.
- Conversion runs on the CPU and does not use the playback hardware
  acceleration settings.
- Jellyfin-compatible clients do not see live TV.
- There is no recording or catch-up.
