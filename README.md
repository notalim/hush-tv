# Hush TV

Anime, movies and shows on a Samsung TV, with nothing else running at home. Hush TV is a [TizenBrew](https://github.com/reisxd/TizenBrew) app module: a page for the TV and a small Node service that runs on the TV next to it. The service finds the streams, sends the headers the video hosts want, and hands the page a local HLS proxy to play.

Status: proof of concept. Anime search and play work in the test rig on a Mac (Node 12, 14 and 18 in TizenBrew's sandbox, the page in Chromium at 1920x1080). The first try on a TV (Tizen 9) ended in TizenBrew's "Service started." loop; 0.1.2 makes the service safe to share a process with TizenBrew (see [Safety](#safety)).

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

1. Open TizenBrew. Press Up while it starts if another module launches by itself. Its home screen must load: if the top bar keeps flashing "Service started." and the screen reloads, see [Troubleshooting](#troubleshooting) first.
2. If an older Hush TV entry is in the list, remove it first (Module Manager, select it, confirm). If the old entry is opened, its service holds the port until the TV restarts, and the new service stays idle.
3. Open Module Manager (the top bar, or the Green button), then "Add GitHub Module".
4. Type `notalim/hush-tv@v0.1.2` (the tag pins a version; without it jsDelivr serves a cached copy for up to 12 hours). Close the keyboard and move off the field; that adds the module.
5. Go back and open Hush TV once. The top right turns green with the service's version within a few seconds. If the service doesn't answer, the page says so, checks again after 2, 4, 8 and 16 s and then every 30 s, and offers Retry. It never reloads itself, and opening it again doesn't restart the service.
6. Red runs a 1080p test (Frieren, episode 1). Yellow runs One Piece episode 1, which offers a 2160p H.264 level.

While testing, the service shows a read-only log to the local network: `curl http://<tv-ip>:8798/log`.

To remove it: Module Manager, select Hush TV, confirm.

## Develop

```sh
npm install
npm run build                       # service/ -> dist/service.js (one file, node 12 target)
TV_NODE=/path/to/node-v18.18.2 npm test   # the service in tizenbrew's sandbox: search, play, proxy
TV_NODE=/path/to/node-v18.18.2 npm run poc  # plus the page in chromium at 1920x1080, plays 30 s
TV_NODE=/path/to/node-v18.18.2 node test/relaunch.mjs  # 20 launches, 20 restarts, injected errors, kill switch
```

`test/tizenbrew-sandbox.cjs` runs the service the way TizenBrew 2.0.5 does (`vm.runInContext` with a copy of the globals and TizenBrew's `require`), keeps TizenBrew's map of started services, and stands in for TizenBrew's module proxy on port 8081. Use the TV's Node version: 18.18.2 on Tizen 9, 14.15.4 on Tizen 7, 12.x on Tizen 6.

## Safety

TizenBrew runs a module's service inside its own Node process, which it shares with TizenBrew's service and other modules' services. On Tizen 9 that is Node 18, where one uncaught exception or unhandled rejection from any of them ends the process, and TizenBrew 2.0.5 can't start its service again until the TV restarts. So the service:

- adds process-wide `uncaughtException` and `unhandledRejection` handlers that log and never rethrow, so an error from any service in the process no longer ends it;
- starts once per process: a second copy finds the first (or any Hush TV answering `/health` on port 8797) and stays idle; if something else holds the port, it logs that and stays idle;
- has a kill switch: 3 errors of its own within 60 s and it closes its ports and stays idle until the TV restarts;
- answers bad input with 4xx, and turns anything a remote host sends back into a rejected request, never a throw.

## Troubleshooting

- **TizenBrew's top bar flashes "Service started." and the screen reloads again and again.** TizenBrew's own service is not running, and TizenBrew 2.0.5 on Tizen 9 can't start it from the app ([TizenBrew #234](https://github.com/reisxd/TizenBrew/issues/234)). Restart the TV (hold the power button until it restarts, or unplug it for 30 s). If the loop is still there, restart it once more. Opening TizenBrew again doesn't help.
- **Hush TV says "service: not answering".** Wait for one or two checks, then press Retry. If it stays, restart the TV; reopening the module doesn't start a service that TizenBrew already counts as started.
- **The page shows a yellow version warning.** The running service is older than the page. Services only update when the TV restarts.

## Licenses

GPL-3.0-only (see LICENSE). The anime source logic follows [ani-cli](https://github.com/pystardust/ani-cli) (GPL-3.0). `app/hls.min.js` is [hls.js](https://github.com/video-dev/hls.js) 1.7.5 (Apache-2.0). Movie and show sources will port code from [kunai](https://github.com/kitsunekode/kunai) (MIT); its notice will travel with that code.

Hush TV hosts no media. It plays what public sites already serve.
