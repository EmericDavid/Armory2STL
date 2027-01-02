# Armory2STL

Turn a game character into a printable resin figurine: a **Figure** that clips into a **Base**, exported as print files in millimetres. A free, non-commercial, open-source Windows desktop app.

The app reads game data on your own machine and never hosts or redistributes any game file. This repository contains none.

## Status

When a retail World of Warcraft install is available, the app loads playable races, body types and customization options directly from your local game files, poses the **Character** in the first frame of its standing animation, and shows the grey print preview standing on a beveled **Base**. Without a local install, a synthetic **Figure** stands in so you can still test the editor and exports. A separate process remeshes open and overlapping parts into one watertight solid at the default 0.1 mm detail.

**Export print files** shows progress while it prepares and saves a 3MF with both named pieces and a zip holding `Base.stl` and `Figure.stl`. Both files use millimetres.

## Build a Character

Under **Character**, choose your retail World of Warcraft folder (or `_retail_`) if the app did not find it automatically. Pick any playable race, body type (**Body 1** or **Body 2**), and customization choices (hair, horns, ears, beards and other options offered by the game). Geometry changes update the grey print preview immediately.

Game table definitions are downloaded at runtime from [WoWDBDefs](https://github.com/wowdev/WoWDBDefs) and cached in the app's user data folder, so later launches reuse the cache and patch layout changes need no app update. Design version 8 saves the race, body type and customization choice IDs. Versions 1 through 7 open with default customization choices.

## Set surface detail

Under **Surface settings**, choose 0.1 mm, 0.075 mm or 0.05 mm and click **Apply**. Finer detail takes longer and uses more memory. Enable **Smooth surfaces** to round facets before remeshing. If solidifying fails, try 0.1 mm or reduce the Print Scale.

Design versions 6 and later save detail and smoothing. Versions 1 through 5 open at 0.1 mm with smoothing off. The app remembers your last detail adjustment for a new Design on this computer.

## Add a Name on the plate

Under **Base**, enter text in **Name on the plate**, choose **Cut-in** or **Raised**, then click **Apply**. Clear the field and apply again for a plain rim. The preview and both exports use the same lettering, centred along the front of the round or oval Base.

The bundled Oswald font supports Latin and Cyrillic lettering. If the name is too wide to stay readable, shorten it or choose a larger Base. Design version 7 saves the text and style. Earlier versions open with a plain rim.

## Fit the Figure to the Base

Under **Figure on the Base**, enter X and Y offsets from the Base centre and a rotation in degrees, then click **Apply changes**. The Plug sits under the feet. Its clipped corner matches the Socket in the Base. If the Socket reaches the bevel, move the Figure inward or choose a larger Base. Figure height is measured from the soles.

To stand on a Prop, set **Lift above Base (mm)** to the height of its top, then move the Prop under the feet. A raised Figure gets a Pillar until it rests on a Prop. For a Pose with one foot on the Base and one on a crate, leave lift at zero and scale the crate to meet the raised foot. Each contact height gets a matching Plug and Socket with the same clearance. Moving a Prop updates both pieces in the print preview.

Clearance starts at 0.15 mm per side. **Export Fit Test** applies pending Figure changes and saves a zip of `Plug.stl` and `Socket.stl`. Print both flat, then turn the Plug over and align the clipped corners. Increase the clearance for a looser fit or decrease it for a tighter fit (0 to 0.5 mm per side). The app remembers your last clearance adjustment on this computer.

Design versions 5 and later save placement and clearance. Opening a Design restores its own settings without changing your printer preference. Versions 1 through 4 open centred with zero rotation and 0.15 mm clearance per side.

## Place Props

Search by file name, for example `crate`, `banner` or `skull`. The first search downloads the [community listfile](https://github.com/wowdev/wow-listfile) and caches names and IDs of world M2 files in the app's user data folder. The app checks for a newer list after three days and can reuse the cache offline. Game Models come from the local install. Search includes Props up to six game yards across any axis and skips missing or unreadable files.

Drag a thumbnail to turn it, then click its name to place the Prop. Select a placement under **Props on the Base**. Use **Move**, **Rotate** or **Scale** to drag a handle, or enter values and click **Apply changes**. Positions are in millimetres from the centre of the Base. Each edit rebuilds the printable Base. A disconnected result leaves the previous placement intact.

Design version 2 saves Prop IDs and transforms only. Version 1 opens with a plain Base. A Design with Props needs a local install containing those IDs.

## Install on Windows

Download the `Armory2STL-Setup-…-x64.exe` installer from the latest [GitHub Release](https://github.com/EmericDavid/Armory2STL/releases/latest). The installer is unsigned. If Windows SmartScreen appears for this download, choose **More info**, then **Run anyway**.

Armory2STL checks for updates at startup. Choose **Update and restart** to download and install a newer version, or **Later** to keep working and check again at the next launch.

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

### Local retail tests

These tests are opt-in and skip in CI or when no retail install is found. They assemble every playable race and body type, verify customization geometry changes and watertight Character export, read real Props and check Base fusion in memory. Cached file lists and table definitions live under the system temporary directory.

```powershell
# Optional for a non-default install
# $env:WOW_INSTALL = 'D:\Games\World of Warcraft'
$env:ARMORY2STL_REAL_DATA = '1'
npm test -- src/gameData/localProvider.test.ts
```

## Release

Run `npm run dist:win` on Windows to build the installer and update metadata in `dist/`. To publish, update the version in `package.json` and `package-lock.json`, commit it, then push a matching `vMAJOR.MINOR.PATCH` tag. The Windows release workflow tests the tagged build and publishes the installer, its `.blockmap` and `latest.yml` together on GitHub Releases. The publish step uses the workflow's built-in `GITHUB_TOKEN` as `GH_TOKEN`. It requires no additional repository secret.

## Layout

- `src/core`: the pipeline. `buildPieces` and `exportPrintFiles` take a **Design** and a game data provider, and return the printable pieces or the export files. This is the main test seam.
- `src/gameData`: the local retail provider for Characters and Props, the runtime WoWDBDefs cache, and the fake provider used by tests and when no install is chosen.
- `src/geometry`, `src/export`: the signed-distance voxel remesh, manifold-3d solids, and the STL and 3MF writers.
- `src/armoryProxy`: the Cloudflare Worker that proxies Blizzard's Character Appearance API without exposing the client secret.
- `src/main`, `src/preload`, `src/renderer`: the Electron main process and geometry worker, the bridge and the grey 3D view.

## Decisions

- **TypeScript, strict.** The **Design** file format, the game data provider interface and the IPC payloads are where a renamed field would break silently, so they are typed. The game-data code copied from wow.export stays JavaScript, close to upstream, so that pulling an upstream fix stays a copy rather than a port; TypeScript's `allowJs` lets both live in one build.
- **Vitest** runs the tests; **electron-vite** builds the main process, the preload and the renderer.
- **manifold-3d** builds and fuses the clean solids; **fflate** writes the zip; **three.js** draws the view.

## License

MIT, see `LICENSE`. Code copied from [wow.export](https://github.com/Kruithne/wow.export) (MIT) is credited in `NOTICE.md`.
