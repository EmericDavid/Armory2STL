# Notices

Armory2STL is released under the MIT License (see `LICENSE`).

## wow.export

The JavaScript in `src/gameData/wowExport` adapts [wow.export at 81cc25e4](https://github.com/Kruithne/wow.export/tree/81cc25e4c500d2153c503b381eba82a906f52ba8/src/js).
The headers identify the upstream CASC, listfile, DBD, WDC, M2, skin, skeleton,
animation, BLP, character customization and character texture compositing
(including `char.fragment.shader`) sources and retain their MIT notice. The
local readers use Node buffers in place of the upstream app's buffer wrapper
and memory mapping, and keep game coordinates Z up.

```
MIT License

Copyright (c) Kruithne <kruithne@gmail.com>
Copyright (c) Marlamin <marlamin@marlamin.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Oswald

The Name on the plate uses Oswald from `@fontsource/oswald`.
Copyright 2016 The Oswald Project Authors (https://github.com/googlefonts/OswaldFont).
The font is distributed under the SIL Open Font License 1.1, included in
`node_modules/@fontsource/oswald/LICENSE`.

## Game data

Armory2STL contains no game files. It reads them on the user's own machine,
from the user's own game access, and never hosts or redistributes them.
