<p align="center">
  <img src="assets/icon.png" alt="Omnimedia logo" width="112" height="112">
</p>

<h1 align="center">Omnimedia</h1>

<p align="center">
  A self-hosted media server for films, series, audiobooks, ebooks, podcasts, and manga.
</p>

<p align="center">
  <strong>Omnimedia is a fork of <a href="https://github.com/Silo-Server/silo-server">Silo</a></strong>, maintained by Pedrod86.
  It is not the official Silo project and is not affiliated with or endorsed by Silo Media L.L.C.
  The code is licensed under the AGPL-3.0-or-later; see <a href="TRADEMARK.md">TRADEMARK.md</a>.
</p>

<p align="center">
  <a href="https://github.com/Pedrod86/Omnimedia/actions/workflows/ci.yml"><img alt="Continuous integration" src="https://img.shields.io/github/actions/workflow/status/Pedrod86/Omnimedia/ci.yml?branch=main&amp;style=flat-square&amp;label=CI"></a>
  <a href="LICENSE"><img alt="AGPL-3.0-or-later license" src="https://img.shields.io/badge/license-AGPL--3.0--or--later-555555?style=flat-square"></a>
</p>

<p align="center">
  <a href="#install-omnimedia">Install Omnimedia</a>
  · <a href="#install-omniplay">Install Omniplay</a>
  · <a href="#plugins">Plugins</a>
  · <a href="https://siloserver.org/docs">Silo's documentation</a>
</p>

---

> [!WARNING]
> Omnimedia is built on Silo, which is pre-release. APIs, configuration, and
> database migrations may change. Back up your deployment before updating.

## What Omnimedia does

<table>
  <tr>
    <td width="33%" valign="top">
      <strong>Play</strong><br><br>
      Direct play when possible, remux when needed, transcode otherwise, with
      VA-API, Quick Sync, and NVENC hardware acceleration.
    </td>
    <td width="33%" valign="top">
      <strong>Organize</strong><br><br>
      One catalog for films, series, audiobooks, ebooks, podcasts, and manga,
      matched through metadata plugins such as TMDB and TVDB.
    </td>
    <td width="33%" valign="top">
      <strong>Connect</strong><br><br>
      Use the included web app, or the Jellyfin/Emby-compatible API with clients
      such as <a href="https://vidhub.okaapps.com/what-does-vidhub-do/">VidHub</a>,
      <a href="https://github.com/jarnedemeulemeester/findroid">Findroid</a>, and
      <a href="https://firecore.com/infuse">Infuse</a>. Client coverage varies.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <strong>Share</strong><br><br>
      Household profiles with their own watch state, library access, and
      parental controls.
    </td>
    <td width="33%" valign="top">
      <strong>Manage</strong><br><br>
      Libraries, users, providers, storage, search, and playback are configured
      in the admin interface, not in config files.
    </td>
    <td width="33%" valign="top">
      <strong>Scale</strong><br><br>
      Start with one integrated server; split proxy and transcode roles across
      shared PostgreSQL and Redis when you need to.
    </td>
  </tr>
</table>

## Install Omnimedia

There are two ways to run it. Most people with a Silo server elsewhere want the first.

### In front of an existing Silo server

For an Ubuntu VPS. Omnimedia's screens run on the VPS and everything behind them comes live from your Silo server, so no videos, posters or library lists are stored on the VPS. You need Silo's web address and, for HTTPS, a domain whose A record points at the VPS.

```sh
curl -fsSL https://raw.githubusercontent.com/Pedrod86/Omnimedia/main/install.sh -o install.sh
sudo PASS_UI=omnimedia bash install.sh
```

It asks for the Silo address and your domain, then prints the address to open. The build needs about 3 GB of free memory and disk for a few minutes.

- **Update:** run the same two commands again.
- **Existing Caddy settings:** the installer writes `/etc/caddy/Caddyfile`. If you added sites to that file yourself, back it up first and put them back afterwards.
- **What Silo sees:** only the VPS's address, never a viewer's. Silo's limits on sign-ins per address are therefore shared by everyone who connects this way.

### As a full server

Requires Docker Compose 2.24 or newer. This runs Omnimedia, PostgreSQL with pgvector, and Redis, with your own media.

```sh
git clone https://github.com/Pedrod86/Omnimedia.git
cd Omnimedia
cp .env.example .env
chmod 600 .env
printf '\nPOSTGRES_PASSWORD=%s\nSECRET_KEY=%s\n' \
  "$(openssl rand -hex 24)" "$(openssl rand -base64 48)" >> .env
```

Set `MEDIA_ROOT` in `.env` to the absolute path of your media, then:

```sh
docker compose up -d
```

Open <http://localhost:8090> and finish the setup. Keep a safe copy of `SECRET_KEY`: saved passwords and keys can't be read without it. Silo's [user manual](https://siloserver.org/docs) covers storage, GPU acceleration, backups and updates, and applies here too.

## Install Omniplay

Omniplay is the phone and TV app. Get it from its [latest release](https://github.com/Pedrod86/silo-android/releases/latest): the **phone** file for phones and tablets, the **tv** file for Android TV, Google TV and Fire TV.

If you used `install.sh`, your own address has short links for it:

| Device | Open in the browser or Downloader |
|---|---|
| Phone or tablet | `https://your-domain/phone` |
| Android TV, Google TV, Fire TV | `https://your-domain/tv` |

Then open Omniplay, enter your server's address, and sign in. Full steps are in the [Omniplay README](https://github.com/Pedrod86/silo-android#install-omniplay).

## Plugins

Upload a plugin's zip in **Admin → Plugins**. Each link has the setup steps.

| Plugin | What it adds |
|---|---|
| [Xtream IPTV](https://github.com/Pedrod86/silo-plugin-xtream) | Live TV, films and series from your IPTV provider |
| [AIOStreams](https://github.com/Pedrod86/silo-plugin-aiostreams) | Search and play from your own AIOStreams setup |
| [Sports Hub](https://github.com/Pedrod86/Sports-results) | Fixtures, results, live scores and news |
| [Book Lookup](https://github.com/Pedrod86/silo-plugin-booklookup) | Ebook and audiobook details from several sources |
| [AI Assistant](https://github.com/Pedrod86/silo-plugin-ai) | Chat with Claude about your library |
| [TorBox Setup](https://github.com/Pedrod86/Pedrod86-silo-plugin-debrid) | Play from your debrid accounts |
| [Transcode Notifier](https://github.com/Pedrod86/silo-plugin-transcode-notify) | Tells viewers when their stream is transcoding |

## Documentation

- [User manual](https://siloserver.org/docs) — installing, configuring, and running Silo
- [Development guide](DEVELOPMENT.md) — source setup, builds, tests, migrations
- [Settings API](docs/settings-api.md), [Downloads API](docs/downloads-api.md), and [Apple Push Display Token](docs/notifications-push-api.md) — client contracts

## Silo

Omnimedia exists because of the work of the [Silo](https://github.com/Silo-Server/silo-server) team. If it is useful to you, please support them through [GitHub Sponsors](https://github.com/sponsors/quick104). Report problems with Omnimedia here, not to Silo.

## License and trademarks

Omnimedia and Silo's source code are licensed under the
**GNU Affero General Public License v3.0 or later** (`AGPL-3.0-or-later`). See
[LICENSE](LICENSE).

The **Silo name, logo, and wordmark are trademarks of Silo Media L.L.C.** and
are not covered by the AGPL. Forks and redistributions may use the code but must
not use the Silo brand as their identity and must remove or replace the brand
assets. Publishing a Silo-branded app to an app store requires written
permission. See [TRADEMARK.md](TRADEMARK.md) for permitted referential use,
including phrases such as "compatible with Silo."
