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
