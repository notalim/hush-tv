# Hush TV

Anime, movies and shows on a Samsung TV, with nothing else running at home. Hush TV is a [TizenBrew](https://github.com/reisxd/TizenBrew) app module: a page for the TV and a small Node service that runs on the TV next to it. The service finds the streams, sends the headers the video hosts want, and hands the page a local HLS proxy to play.

Status: proof of concept. Anime search and play work in the test rig on a Mac (Node 12, 14 and 18 in TizenBrew's sandbox, the page in Chromium at 1920x1080). Not yet run on a TV. The plan is in [PLAN.md](PLAN.md).

![The proof of concept playing a 2160p level](docs/poc-2160p.png)

## How it works

```
TV
├─ TizenBrew (installed app)
│  ├─ its service on 127.0.0.1:8081 serves this module's page from jsDelivr
│  └─ runs this module's service (dist/service.js) inside its own Node process
├─ Hush TV page (app/): search, episodes, hls.js player
└─ Hush TV service (dist/service.js) on 127.0.0.1:8797
   ├─ /api/anime/search, /episodes, /play: miruro.cx, the way ani-cli reads it
   └─ /api/anime/p/…: signed proxy links; playlists rewritten, segments streamed with Referer and Origin
```

## Add it on a TV

You need TizenBrew 2.x on the TV, with Developer Mode's host set to 127.0.0.1.

1. Open TizenBrew. Press Up while it starts if another module launches by itself.
2. Open Module Manager (the top bar, or the Green button), then "Add GitHub Module".
3. Type `notalim/hush-tv@v0.1.1` (the tag pins a version; without it jsDelivr serves a cached copy for up to 12 hours). Close the keyboard and move off the field; that adds the module.
4. Go back and open Hush TV. The page waits up to 30 s for its service.
5. Red runs a 1080p test (Frieren, episode 1). Yellow runs One Piece episode 1, which offers a 2160p H.264 level.

While testing, the service shows a read-only log to the local network: `curl http://<tv-ip>:8798/log`.

To remove it: Module Manager, select Hush TV, confirm.

## Develop

```sh
npm install
npm run build                       # service/ -> dist/service.js (one file, node 12 target)
TV_NODE=/path/to/node-v18.18.2 npm test   # the service in tizenbrew's sandbox: search, play, proxy
TV_NODE=/path/to/node-v18.18.2 npm run poc  # plus the page in chromium at 1920x1080, plays 30 s
```

`test/tizenbrew-sandbox.cjs` runs the service the way TizenBrew 2.0.5 does (`vm.runInContext` with a copy of the globals and TizenBrew's `require`) and stands in for TizenBrew's module proxy on port 8081. Use the TV's Node version: 18.18.2 on Tizen 9, 14.15.4 on Tizen 7, 12.x on Tizen 6.

## Licenses

GPL-3.0-only (see LICENSE). The anime source logic follows [ani-cli](https://github.com/pystardust/ani-cli) (GPL-3.0). `app/hls.min.js` is [hls.js](https://github.com/video-dev/hls.js) 1.7.5 (Apache-2.0). Movie and show sources will port code from [kunai](https://github.com/kitsunekode/kunai) (MIT); its notice will travel with that code.

Hush TV hosts no media. It plays what public sites already serve.
