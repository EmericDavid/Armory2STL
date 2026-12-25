# Armory2STL

Turn a game character into a printable resin figurine: a **Figure** that clips into a **Base**, exported as print files in millimetres. A free, non-commercial, open-source Windows desktop app.

The app reads game data on your own machine and never hosts or redistributes any game file. This repository contains none.

## Status

The app shows a synthetic **Figure** standing on a round, beveled 32 mm **Base**. The fake game data provider supplies overlapping body parts, open shoulder guards and a zero-thickness cape. A worker remeshes them into one solid at 0.1 mm detail. The grey view shows the geometry that will print.

**Export print files** writes a 3MF with both named pieces and a zip holding `Base.stl` and `Figure.stl`. Both files use millimetres.

## Develop

Needs Node.js 22.12 or later, on Windows.

```powershell
npm install
npm run dev        # run the app with hot reload
npm run build      # build into out/
npm start          # run the built app
npm run typecheck
npm test
```

Electron downloads its binary the first time it runs.

## Layout

- `src/core`: the pipeline. `buildPieces` and `exportPrintFiles` take a **Design** and a game data provider, and return the printable pieces or the export files. This is the main test seam.
- `src/gameData`: the game data provider interface and the fake provider used by tests and early builds.
- `src/geometry`, `src/export`: the signed-distance voxel remesh, manifold-3d solids, and the STL and 3MF writers.
- `src/armoryProxy`: the Cloudflare Worker that proxies Blizzard's Character Appearance API without exposing the client secret.
- `src/main`, `src/preload`, `src/renderer`: the Electron main process and geometry worker, the bridge and the grey 3D view.

## Decisions

- **TypeScript, strict.** The **Design** file format, the game data provider interface and the IPC payloads are where a renamed field would break silently, so they are typed. The game-data code copied from wow.export stays JavaScript, close to upstream, so that pulling an upstream fix stays a copy rather than a port; TypeScript's `allowJs` lets both live in one build.
- **Vitest** runs the tests; **electron-vite** builds the main process, the preload and the renderer.
- **manifold-3d** builds and fuses the clean solids; **fflate** writes the zip; **three.js** draws the view.

## License

MIT, see `LICENSE`. Code copied from [wow.export](https://github.com/Kruithne/wow.export) (MIT) is credited in `NOTICE.md`.
