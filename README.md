# Afterglow

Your own interface for movies and shows, with an episode calendar and multiple users.
Jellyfin provides the files, accounts and streaming behind the scenes.

## Getting started

1. Set `JELLYFIN_URL` in `compose.yaml` to the address of your Jellyfin server (10.11 or newer).
2. Run `docker compose up -d --build`.
3. Open `http://your-server:8420` and sign in with your Jellyfin account.

## Good to know

- Create new users in Jellyfin. Everyone has their own watch history, list and followed shows.
- The calendar uses TVmaze (CC BY-SA) and covers shows only, not movie releases.
- Followed shows are stored in `follows.json` in the `/data` volume.
- Play on TV: the server finds Chromecast and Android TV devices itself. Both must be on the same network. Without host networking, set `CAST_DEVICES="Living room=192.168.1.20"`.
- Only expose the app to the internet over https: sign-in details pass through it.

## Development

`npm ci`, `npm run build`, `npm test`, then `JELLYFIN_URL=... npm start`.

Player keys: space (pause), arrows (seek, volume), F (full screen), M (mute), N (next episode), Esc (back).
