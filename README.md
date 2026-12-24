<h1><picture><source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg"><img src="docs/logo-light.svg" alt="Afterglow" width="360"></picture></h1>

Your own interface for movies and shows, with an episode calendar and multiple users.
Jellyfin provides the files, accounts and streaming behind the scenes.

## Getting started

You need a Jellyfin server, version 10.11.10 or newer. Older versions have [known](https://github.com/jellyfin/jellyfin/security/advisories) security problems.

1. Download [`compose.yaml`](compose.yaml) and set `JELLYFIN_URL` to the address of your Jellyfin server.
2. Run `docker compose up -d`.
3. Open `http://your-server:8420` and sign in with your Jellyfin account.

The image is available for amd64 and arm64. To update: `docker compose pull && docker compose up -d`.

## Without Jellyfin (test version)

The `next` image can run on its own, in one container: [`compose.standalone.yaml`](compose.standalone.yaml). Leave out `JELLYFIN_URL`, mount your media read-only and open port 8421. The setup code for the first account is in the container log. After that you choose the folders with your shows and movies; change them later in Settings. Everything under `/media` can be chosen.

- Accounts: passwords are stored with Argon2id, sessions in a cookie that scripts cannot read, and repeated guesses are slowed down. Passkeys work when Afterglow has an https address; set `PUBLIC_URL` to that address, and `TRUST_PROXY=1` when a reverse proxy sits in front of it.
- Profiles: up to 8 per account, each with its own history, list and settings, and an optional PIN.
- Descriptions, cast and artwork for shows come from [TVmaze](https://www.tvmaze.com) (CC BY-SA), no key needed. Movies, and logos and backgrounds without text, come from TMDB; the owner adds a free key under Settings > Library, or sets `TMDB_API_KEY`. This product uses the TMDB API but is not endorsed or certified by TMDB.
- Playback: the picture is passed on untouched whenever your browser or TV can show it; only the sound is converted then. Otherwise an NVIDIA graphics card converts it, or the processor when there is none. HDR is turned into normal colours where needed.
- Subtitles: inside the file or next to it, such as `Name.en.srt`.
- App for Windows and macOS, in [`desktop`](desktop): [download the test version](https://github.com/lennertvh1/Afterglow/releases/tag/desktop-beta). Download episodes and movies in it and watch them without a connection, with the same screens. What you watched goes back to your server as soon as it can be reached; when you watched further somewhere else in the meantime, the newest wins.
- TV app for Android TV and Google TV, in [`tv-app`](tv-app): open `your-server:8421/tv` with the Downloader app on the TV. The app finds the server and shows a code that you approve on your phone. It plays your files itself, with HDR and surround sound where the TV supports them.
- Made ready in advance, with low priority and never while someone is watching: pictures on the timeline, and where intros and credits are. Intros are found by comparing the sound of the episodes of a season.
- New files appear within a minute. On network folders that do not report changes it can take 15 minutes.
- Downloads to watch without internet: the original file, or an MP4 in 1080p or 720p that plays on every phone. The Downloads page shows what is busy and the history; the owner can see everyone's.
- Artwork: the owner can choose another background or poster on the page of a show.
- Forgot the owner password? `docker exec -i afterglow-next node server.mjs reset-password <name>`, type the new password, then Ctrl+D.

## Good to know

- Create new users in Jellyfin. Everyone has their own watch history, list and followed shows.
- The calendar uses TVmaze (CC BY-SA) and covers shows only, not movie releases.
- Followed shows are stored in `follows.json` in the `/data` volume.
- Play on TV: the server finds Chromecast and Android TV devices itself. Both must be on the same network. Without host networking, set `CAST_DEVICES="Living room=192.168.1.20"`.
- Activity: the log lives in `activity.json` and keeps the last 5,000 entries. Everyone sees their own; Jellyfin administrators can see everyone's.
- Sessions end after 30 days without use. Repeated wrong passwords have to wait longer and longer.
- Only expose the app to the internet over https: sign-in details pass through it. With a reverse proxy in front of it, set `TRUST_PROXY=1`, so wrong passwords count per visitor and not for everyone together. Only do this when Afterglow cannot be reached around the proxy.
- With Jellyfin and visitors from the internet: add the address of Afterglow, and of your reverse proxy, to Known proxies under Networking in Jellyfin. Otherwise Jellyfin takes everyone for a visitor on your own network.
- Through Afterglow only the parts of Jellyfin that the app uses can be reached. Manage Jellyfin at its own address.

## Development

`npm ci`, `npm run build`, `npm test`, then `JELLYFIN_URL=... npm start`.

Player keys: space (pause), arrows (seek, volume), F (full screen), M (mute), N (next episode), Esc (back).

## License

[MIT](LICENSE). Afterglow also includes [Preact](https://preactjs.com) (MIT), [hls.js](https://github.com/video-dev/hls.js) (Apache 2.0), [SimpleWebAuthn](https://simplewebauthn.dev) (MIT) and the [Funnel](https://github.com/Dicotype/Funnel) typefaces (SIL Open Font License 1.1). The image contains the [ffmpeg build of the Jellyfin project](https://github.com/jellyfin/jellyfin-ffmpeg) (GPL 3.0), as a separate program. Afterglow is not affiliated with the Jellyfin project.
