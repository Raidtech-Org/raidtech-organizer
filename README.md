<h1 align="center">
  <img alt="" src="packages/web/src/assets/raidtech-logo.png" width="96"><br>
  Raidtech Organizer
</h1>

<p align="center">
  <a href="https://github.com/raidoudou/raidtech-organizer/actions/workflows/ci.yml">
    <img alt="CI" src="https://github.com/raidoudou/raidtech-organizer/actions/workflows/ci.yml/badge.svg?branch=raidtech">
  </a>
  <a href="https://github.com/raidoudou/raidtech-organizer/actions/workflows/docker.yml">
    <img alt="Docker" src="https://github.com/raidoudou/raidtech-organizer/actions/workflows/docker.yml/badge.svg?branch=raidtech">
  </a>
</p>

Raidtech Organizer sorts what JDownloader downloads into Jellyfin libraries (**movies, series and
anime**): it identifies each file with TMDB, renames it to Jellyfin's conventions, writes its metadata
(NFO, artwork) and files it in the right library. It also renames the files a library already holds,
in place, without copying them.

It is a fork of [Kinoshelf](https://github.com/DjLeChuck/kinoshelf) by DjLeChuck (MIT), with the
look of the Raidtech ecosystem and a few additions for a TrueNAS + JDownloader + Jellyfin setup.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/libraries.png">
    <img alt="The Libraries page: a movie library with its filters and the page of one film" src="docs/images/libraries-light.png" width="900">
  </picture>
</p>

## What this fork adds

- **Anime library**: an anime (Animation with Japanese as original language, or the TMDB keyword
  `anime`) goes to its own library, set by `into.anime` on a downloads folder. A series library can
  show its shows and its movies apart.
- **Rename only inside a library**: a file a library already holds is renamed, never copied, even
  when it sits on another mount; the move is refused instead (`move.cross-device`). Tools that watch
  the files, such as Tdarr, do not see a new file.
- **Release cleanup**: after a move, what the release left behind (a `readme.txt`, for example) is
  set aside in the configuration folder, and undoing the batch puts it back.
- **A file stays in its library**: in Arrivals, a file found in a library defaults to that library as
  its destination (an anime in Animes is no longer offered Series).
- **Validations are remembered**: a work chosen by hand is kept for the file's path, so the next scans
  take it instead of reading the name again (an episode TMDB lacks included).
- **Ignore for good**: an ignored file stays out of the next scans (a special, a bonus TMDB does not
  know); Settings › Ignored files shows it again.
- **Discord cards**: one card per work that went through, with its poster, library and quality, and a
  link button to the files to validate or to the History once the address of the UI is set
  (`notify.publicUrl`).
- **Fixes**: completing the NFO and images of a file already in place is no longer reported as a
  failure, and a TMDB image sent with no content type is accepted when it is one.
- **JDownloader scripts** in [`contrib/jdownloader/`](contrib/jdownloader/README.md): two Event
  Scripter scripts move finished downloads (and extracted archives) to the watched folder, then remove
  the empty folders they leave.
- **Raidtech look**: the planet logo, the cyan accent, glass panels and the Quicksand font, as in
  Raidtech HUB and the Raidtech Jellyfin theme, in dark and light.

Everything else comes from Kinoshelf, listed below.

## Screenshots

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/arrivals.png">
        <img alt="Arrivals: downloads ready to transfer, with their TMDB candidates" src="docs/images/arrivals-light.png">
      </picture>
      <p align="center"><b>Arrivals</b>: what waits for a decision</p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/libraries-series.png">
        <img alt="An anime library: seasons, versions, NFO, images and missing episodes" src="docs/images/libraries-series-light.png">
      </picture>
      <p align="center"><b>Series and anime</b>: seasons and missing episodes</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/history.png">
        <img alt="History: a batch with what it wrote and its Undo button" src="docs/images/history-light.png">
      </picture>
      <p align="center"><b>History</b>: every batch can be undone</p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/system-health.png">
        <img alt="System: the health of the server, ffprobe, the database, disks and folder watching" src="docs/images/system-health-light.png">
      </picture>
      <p align="center"><b>System</b>: health, logs and maintenance</p>
    </td>
  </tr>
</table>

## Features

**Identify and organize**

- **Libraries** organized in place, and **downloads folders** whose files are identified then copied,
  hardlinked or moved into them. Movies, series and anime can live in separate libraries.
- A matcher built on [guessit](https://github.com/opensubtitles/guessit-js) and TMDB: a score and a
  threshold decide, and anything uncertain waits for you. A series is validated as a **release**, not
  file by file.
- **Arrivals**: the files that could not be placed with confidence wait here, with their TMDB
  candidates and score. You pick the candidate and the destination library.
- **Several versions** of a movie or an episode (1080p and 2160p) side by side, listed once, with a
  coverage matrix per series.
- **Missing episodes** of a series, counted from TMDB without rescanning.

**Safe by design**

- A preview before every write, the renaming never overwrites an existing file, every batch can be
  undone, no silent copy when a hardlink fails.
- A journal of everything written, with its own **History**.

**Metadata**

- **Naming and metadata options** for Jellyfin (and Plex or Kodi): the TMDB id in the names or not,
  and Kodi-format NFO with artwork or nothing.
- NFO (`movie.nfo`, `tvshow.nfo`, per episode), poster, fanart, clear logo, season posters and
  episode thumbnails, also for a library that is already organized.
- **Artwork you choose** among TMDB's images or from an address of your own; the replaced image is kept
  and the change can be undone.
- **Collections** (sagas): set, rename and choose their images, and send them to Jellyfin or Plex.

**Getting downloads in**

- By watching a folder that only holds finished downloads (the JDownloader scripts fill it), or from a
  client's "on completion" hook (`kinoshelf submit`).
- **Notifications**: Jellyfin and Plex library refresh, webhooks (generic, Gotify, ntfy, Discord).

**Run it and watch it**

- A **System** page: health checks, a live filtered log, TMDB usage, maintenance and a diagnostic
  archive. An **activity panel** shows background tasks everywhere.
- A **REST API** (OpenAPI) and a **command line** (`scan`, `process`, `undo`, `submit`, `tidy`,
  `cleanup`) over the same core.
- French and English, dark and light themes.

## Quick start

Each push to the `raidtech` branch publishes the image `ghcr.io/raidoudou/raidtech-organizer:raidtech`
(`amd64`). A `compose.yaml`, for Docker Compose or Dockge:

```yaml
services:
  raidtech:
    image: ghcr.io/raidoudou/raidtech-organizer:raidtech
    restart: unless-stopped
    ports:
      - '8484:8484'
    environment:
      PUID: 1000 # a user that can write in the media folders
      PGID: 1000
    volumes:
      - ./config:/config
      - /srv/media:/srv/media # downloads and libraries in one mount, at the same path
    stop_grace_period: 5m
```

```sh
docker compose up -d
```

Open `http://<your-server>:8484`: the welcome page asks for your TMDB key (your own, from
[themoviedb.org](https://www.themoviedb.org/settings/api)), creates the API key and walks you through
your first library. To update, pull the image again (Dockge: **Update**).

The internal names are still Kinoshelf's: the environment variables (`KINOSHELF_*`), the command
(`kinoshelf`) and the database file.

## Documentation

The pages in [`docs/`](docs/README.md) come from Kinoshelf and still name it; what they describe holds
for Raidtech Organizer.

| Page                                                   | What is in it                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------- |
| [Installation](docs/0-installation.md)                 | Docker, standalone binary, service, permissions, first key, proxy |
| [Concepts and web UI](docs/1-web-ui.md)                | How a file is handled, Welcome, Arrivals, History, Settings       |
| [Libraries](docs/2-libraries.md)                       | Scan, filters, versions, artwork, collections                     |
| [System](docs/3-system.md)                             | Health, logs, TMDB usage, maintenance, diagnostic                 |
| [Getting downloads in](docs/4-getting-downloads-in.md) | Download client hooks, folder watcher                             |
| [Output options](docs/5-output-options.md)             | The `naming` and `metadata` options, Plex, Jellyfin and Kodi      |
| [Configuration](docs/6-configuration.md)               | `config.yaml`, environment variables, notifications               |
| [Command line](docs/7-cli.md)                          | `scan`, `process`, `undo`, `submit`, `tidy`, `cleanup`            |
| [REST API](docs/8-api.md)                              | Authentication, routes, events                                    |
| [Development](docs/9-development.md)                   | Building, testing, documentation, conventions                     |
| [JDownloader](contrib/jdownloader/README.md)           | The Event Scripter scripts and their folders                      |

## License

[MIT](LICENSE), like Kinoshelf, whose copyright notice is kept. Parsing relies on
[guessit-js](https://github.com/opensubtitles/guessit-js) (LGPL-3.0), used as an unmodified
dependency. The Quicksand font is under the SIL Open Font License.

This product uses the TMDB API but is not endorsed or certified by TMDB.
