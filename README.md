<h1><picture><source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg"><img src="docs/logo-light.svg" alt="Afterglow" width="360"></picture></h1>

Your own interface for movies and shows, with an episode calendar and multiple users.
Jellyfin provides the files, accounts and streaming behind the scenes.

## Getting started

You need a Jellyfin server, version 10.11 or newer.

1. Download [`compose.yaml`](compose.yaml) and set `JELLYFIN_URL` to the address of your Jellyfin server.
2. Run `docker compose up -d`.
3. Open `http://your-server:8420` and sign in with your Jellyfin account.

The image is available for amd64 and arm64. To update: `docker compose pull && docker compose up -d`.

## Good to know

- Create new users in Jellyfin. Everyone has their own watch history, list and followed shows.
- The calendar uses TVmaze (CC BY-SA) and covers shows only, not movie releases.
- Followed shows are stored in `follows.json` in the `/data` volume.
- Play on TV: the server finds Chromecast and Android TV devices itself. Both must be on the same network. Without host networking, set `CAST_DEVICES="Living room=192.168.1.20"`.
- Activity: the log lives in `activity.json` and keeps the last 5,000 entries. Everyone sees their own; Jellyfin administrators can see everyone's.
- Only expose the app to the internet over https: sign-in details pass through it.

## Development

`npm ci`, `npm run build`, `npm test`, then `JELLYFIN_URL=... npm start`.

Player keys: space (pause), arrows (seek, volume), F (full screen), M (mute), N (next episode), Esc (back).

## License

[MIT](LICENSE). Afterglow also includes [Preact](https://preactjs.com) (MIT), [hls.js](https://github.com/video-dev/hls.js) (Apache 2.0) and the [Funnel](https://github.com/Dicotype/Funnel) typefaces (SIL Open Font License 1.1). Afterglow is not affiliated with the Jellyfin project.
