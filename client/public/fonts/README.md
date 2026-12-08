# Vendored fonts

These WOFF2 files are the verbatim Latin and Latin-Ext subsets Google Fonts served for the original reader and UI stylesheet; no files were re-encoded, subsetted or instanced.

## Newsreader (v26)

OFL 1.1: [Newsreader-OFL.txt](Newsreader-OFL.txt) (SHA-256: `fdfad38143ec470553cae82a1e45320bdd1b9ec70415d37bd0171051d8a4ded8`). Upstream: [ofl/newsreader/OFL.txt](https://github.com/google/fonts/blob/main/ofl/newsreader/OFL.txt). The upstream notice declares no Reserved Font Name.

| Local file | Exact source URL | SHA-256 |
| --- | --- | --- |
| `newsreader-v26-latin-ext-italic.woff2` | https://fonts.gstatic.com/s/newsreader/v26/cY9CfjOCX1hbuyalUrK439vCgIhCFpY.woff2 | `bb24f6648f75d909eb74535916015c97ef72a1344e532ec7bbaf3f80eb6f389f` |
| `newsreader-v26-latin-italic.woff2` | https://fonts.gstatic.com/s/newsreader/v26/cY9CfjOCX1hbuyalUrK439vCjohC.woff2 | `5dfcd10d24af8c82927ba57f7983dd997f7b200594c09c35a1b1ed9fc4597506` |
| `newsreader-v26-latin-ext-normal.woff2` | https://fonts.gstatic.com/s/newsreader/v26/cY9AfjOCX1hbuyalUrK439DyjJBG.woff2 | `45683de03de37187604102316c0b42c0cb2d8dc9c4140a20ad471c3148cc1278` |
| `newsreader-v26-latin-normal.woff2` | https://fonts.gstatic.com/s/newsreader/v26/cY9AfjOCX1hbuyalUrK4397yjA.woff2 | `6e4f2958c3a7c4a80acde4e5a679abe7e01bc1e30b92be3c7a8b696ef401d101` |

## Instrument Sans (v4)

OFL 1.1: [InstrumentSans-OFL.txt](InstrumentSans-OFL.txt) (SHA-256: `9e27a72ed30eb49a08678f6a5d6ed98ec7ba5368f541637ee0683ec9134ef966`). Upstream: [ofl/instrumentsans/OFL.txt](https://github.com/google/fonts/blob/main/ofl/instrumentsans/OFL.txt). The upstream notice declares no Reserved Font Name.

| Local file | Exact source URL | SHA-256 |
| --- | --- | --- |
| `instrument-sans-v4-latin-ext-italic.woff2` | https://fonts.gstatic.com/s/instrumentsans/v4/pxitypc9vsFDm051Uf6KVwgkfoSbSnNPooZAN0lInHGpCWNu2ZGRu3k.woff2 | `2c2d6eb042595041b9e9077ca76962ef3b8dabd7e50169a47de343a24cec05f6` |
| `instrument-sans-v4-latin-italic.woff2` | https://fonts.gstatic.com/s/instrumentsans/v4/pxitypc9vsFDm051Uf6KVwgkfoSbSnNPooZAN0lInHGpCWNu15GR.woff2 | `77210cdde0281b5ecb0d592e063a98656f1bc36993a3b98f506eb91ff4a433a5` |
| `instrument-sans-v4-latin-ext-normal.woff2` | https://fonts.gstatic.com/s/instrumentsans/v4/pxiTypc9vsFDm051Uf6KVwgkfoSxQ0GsQv8ToedPibnr0She1YmV.woff2 | `c4fcfea41f2c1cfeea9211fa43679845454a1d0e0d7e95e069c7e73c4ae302d2` |
| `instrument-sans-v4-latin-normal.woff2` | https://fonts.gstatic.com/s/instrumentsans/v4/pxiTypc9vsFDm051Uf6KVwgkfoSxQ0GsQv8ToedPibnr0SZe1Q.woff2 | `2ee17598a98d8a59e4df8152d015bec9ab8e4d5672cc0ab42bef806b568e3971` |

## Refreshing the fonts

1. Request the original Google Fonts CSS2 stylesheet using a current Chrome user agent: Newsreader (normal and italic, optical size 6–72, weight 400–700) and Instrument Sans (normal and italic, weight 400–700), with display=swap.
2. Download the WOFF2 files referenced by its Latin and Latin-Ext blocks only. Keep their bytes unchanged, use the new family versions in the local filenames, and fetch each upstream OFL.txt unmodified.
3. Record the exact source URLs, versions and SHA-256 checksums (including each OFL) here. Update the eight matching declarations in `client/src/fonts.css` with the served descriptors and local files, and update the single Newsreader normal Latin preload in `client/index.html`.
4. Build the client and verify that the font files and OFL notices are copied to dist/fonts without alteration; verify rendering and same-origin requests in a browser. Remove the superseded files only after the references are updated.


## Atkinson Hyperlegible (Fontsource 5.3.1)

Unmodified WOFF2 files from the pinned [@fontsource/atkinson-hyperlegible archive](https://registry.npmjs.org/@fontsource/atkinson-hyperlegible/-/atkinson-hyperlegible-5.3.1.tgz); OFL 1.1 notice [AtkinsonHyperlegible-OFL.txt](AtkinsonHyperlegible-OFL.txt) (SHA-256: `e137caeef2ff7c04fbf87078ad09cf3dcba8a3a58a4aa4e2f399d42c50bc4b18`). No runtime package dependency.

| Local file (archive path: `package/files/<local file>`) | SHA-256 |
| --- | --- |
| `atkinson-hyperlegible-latin-400-italic.woff2` | `bc8825fd435d4aa8e31449937826d583a7daaae15a83832c91b38375131ebf08` |
| `atkinson-hyperlegible-latin-400-normal.woff2` | `d64ba838ef5472bba248620ec4fd8b5aa7cf0db2908e0bb230600caf279ba7bc` |
| `atkinson-hyperlegible-latin-700-italic.woff2` | `73e0c9e1e284128dda599558f7c15bd5f3c056442c31dfae950528a16b3835cf` |
| `atkinson-hyperlegible-latin-700-normal.woff2` | `140e2bd25a7315c8a062508391426b0d8c3297400c947b8d847be28f73a199f0` |
| `atkinson-hyperlegible-latin-ext-400-italic.woff2` | `90d887d541fe6e912d15f826aae6ca1190efcf172b65401704472475ed771049` |
| `atkinson-hyperlegible-latin-ext-400-normal.woff2` | `61eeb0eb8b881a84d069e67be1723f5b353b0b9b866ad8e7ad9dba66cdc4dabd` |
| `atkinson-hyperlegible-latin-ext-700-italic.woff2` | `43471ea6265ba9619c8c12d3f9f53c9e1741fa3af69f6b658100a841b09398c8` |
| `atkinson-hyperlegible-latin-ext-700-normal.woff2` | `840ced16f975d8abc2594b436d0206649e0c2a7327e36750ff849d3d37c3c02e` |

## Lexend (Fontsource 5.3.1)

Unmodified WOFF2 files from the pinned [@fontsource-variable/lexend archive](https://registry.npmjs.org/@fontsource-variable/lexend/-/lexend-5.3.1.tgz); OFL 1.1 notice [Lexend-OFL.txt](Lexend-OFL.txt) (SHA-256: `cdfed8f91b0660b004befb744757918b7c7d40dc2201b6c6d0a86b2fab9408f8`). No runtime package dependency.

| Local file (archive path: `package/files/<local file>`) | SHA-256 |
| --- | --- |
| `lexend-latin-ext-wght-normal.woff2` | `b5d815d42066da25e5894bdfe47a415e1f79ef436486e3f843b475806d2e613c` |
| `lexend-latin-wght-normal.woff2` | `b7e7538f59bff1812841d7627f8e49e70fe86438f9f7b397a028c0d05301c874` |
| `lexend-vietnamese-wght-normal.woff2` | `aab0b318aab11e9f0bcd21ff9d2b0ff6ad7a3f061a071b53af670d4749d2cba2` |

## OpenDyslexic (upstream compiled faces)

Verbatim, full upstream WOFF2 files pinned to [1824da5c0e41dc3e13ffc7f3a636dcaf695d61b7](https://github.com/antijingoist/opendyslexic/tree/1824da5c0e41dc3e13ffc7f3a636dcaf695d61b7); OFL 1.1 notice [OpenDyslexic-OFL.txt](OpenDyslexic-OFL.txt) (SHA-256: `caafcccfb70fc72458fcbda812ec8f0a06cb300cbabb87eabbb30b946124394b`). No re-encoding or modification of the Reserved Font Name.

| Local file | Exact source URL | SHA-256 |
| --- | --- | --- |
| `opendyslexic-400-normal.woff2` | https://raw.githubusercontent.com/antijingoist/opendyslexic/1824da5c0e41dc3e13ffc7f3a636dcaf695d61b7/compiled/OpenDyslexic-Regular.woff2 | `0441bc21071e42db57c217f93fbc48d3b55a2987c02814c94dc93621c42e8695` |
| `opendyslexic-700-normal.woff2` | https://raw.githubusercontent.com/antijingoist/opendyslexic/1824da5c0e41dc3e13ffc7f3a636dcaf695d61b7/compiled/OpenDyslexic-Bold.woff2 | `b534a0b84ef3cca941ebdb506ce3f4e0010aa4ef881271bac8b6959dbf694fbf` |
| `opendyslexic-400-italic.woff2` | https://raw.githubusercontent.com/antijingoist/opendyslexic/1824da5c0e41dc3e13ffc7f3a636dcaf695d61b7/compiled/OpenDyslexic-Italic.woff2 | `b18685dcb99b4ba903549d215c0ae2ab39a5087097614fd4100ae6d387332b47` |
| `opendyslexic-700-italic.woff2` | https://raw.githubusercontent.com/antijingoist/opendyslexic/1824da5c0e41dc3e13ffc7f3a636dcaf695d61b7/compiled/OpenDyslexic-BoldItalic.woff2 | `d055755690b99774a69e90600d1efc60b99ce05b3092155165609453b4b81c34` |
