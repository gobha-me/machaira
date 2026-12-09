# Geneva 1599 semantic ranking measurement (#351)

This is a **measurement-only** fixture, not a change to production ranking or
a claim about the live index. It uses the complete public-domain Geneva1599
module, rather than a handful of cherry-picked verses. The live observation in
#351 also included Enoch and Jubilees and may have used different provider
pooling/prefix configuration; its observed rank cannot be asserted from this
local Geneva-only run.

## Provenance and methodology

- Application baseline: main at `a071b9631a121ca96266fe93a368b8f25eef47ed`.
  Extracted via the actual `readPlainChapterWithSummary` SWORD reader from a
  disposable native-enabled checkout (no production access). 66 books,
  31,064 nonempty verses, 40 empty skipped. Embedding inputs match
  `stageChunk`: `bookName chapter:verse\ncontent`. Raw query strings match
  `requestEmbeddings`. No external embedding calls.
- Text: [CrossWire Geneva1599 v2.0 (public domain)](https://www.crosswire.org/sword/modules/ModInfo.jsp?modName=Geneva1599).
  [Raw module ZIP](https://www.crosswire.org/ftpmirror/pub/sword/packages/rawzip/Geneva1599.zip),
  SHA-256 `8eac71cd05fd8decced99609833cc492fa63fcaf957c1580f5b526ed7c08446c`.
  Extracted corpus JSON SHA-256
  `8a42de34a3cc6d468c028604d6860f457eba49f705f81f6467141c1e97f70df9`.
- Model: [BAAI/bge-base-en-v1.5 (MIT)](https://huggingface.co/BAAI/bge-base-en-v1.5),
  immutable revision `a5beb1e3e68b9ab74eb54cfd186867f64f240e1a`.
  Official [ONNX weights](https://huggingface.co/BAAI/bge-base-en-v1.5/blob/a5beb1e3e68b9ab74eb54cfd186867f64f240e1a/onnx/model.onnx)
  SHA-256 `9bc579acdba21c253c62a9bf866891355a63ffa3442b52c8a37d75b2ccb91848`;
  tokenizer SHA-256 `d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66`.
  CPU inference, CLS pooling, unit-normalized 768-dimensional float32 vectors,
  no search instruction prefix, max 512 tokens (model limit). All corpus
  inputs fit the application's 18,000-character staging bound.
- Baseline: cosine ranking, as in main's `vec0` and `vec_distance_cosine`.
- Candidate A: a hand-curated Early Modern **spelling** demonstration map in
  `generate.py`, fixed before the ranking run and applied only to body text
  before embedding. It contains both frequent corpus forms and known
  spellings from all four acceptance verses, including rare forms. All
  replacements are literal whole-word rules, with no verse-conditional
  substitutions or synonym expansion; however, **selection of the map was
  not query-independent**. Original display text is retained. These ranks
  measure what this exact map can do, not an unbiased estimate of a general
  spelling normalizer.
- Candidate B: raw baseline embeddings plus normalized-text BM25
  (k1=1.2, b=0.75, specified stopword list, negation retained). Fixed score
  `0.8 * cosine + 0.2 * BM25 / maxBM25`, with corpus-wide IDF and average
  length. This requires no extra embedding calls for ranking. The weight was
  chosen before any result, not tuned against the three queries.

## Regeneration (not in CI)

Use a disposable native-enabled checkout on the baseline SHA. Install the
verified public archive into that checkout's ignored
`server/data/sword/.sword/` directory, **not** the live installation. Run
`npx tsx server/test/fixtures/semantic-geneva/extract.ts /tmp/geneva-corpus.json`
from a checkout containing this fixture; the extraction script checks the
book/verse counts. Download the two pinned public model files locally and
verify their SHA-256 digests before inference. Use a disposable Python 3.12
environment with numpy 2.5.5, onnxruntime 1.32.0 and tokenizers 0.23.3.

```sh
python server/test/fixtures/semantic-geneva/generate.py \
  --corpus /tmp/geneva-corpus.json \
  --model /tmp/model.onnx \
  --tokenizer /tmp/tokenizer.json \
  --output server/test/fixtures/semantic-geneva/ranking.json \
  --cache-dir /tmp/geneva-ranking-cache
```

Cache is local only and keyed by exact model/tokenizer hashes and input text.
The generator embeds the full corpus once and re-embeds only passages changed
by normalization. It calculates each approach over every nonempty verse.
The committed fixture retains the union of the top ranking prefixes through
each target (at least ten, capped at 120 per query/method) plus all target
verses. Fixed float32 vectors are little-endian base64. The full-corpus rank
is recorded even if outside that prefix; the offline test verifies exact
ranks within the prefix and a lower bound outside it. The test also drives
the same main `vec0` partition query and exact cosine function using the
candidate vectors, recomputes lexical scores, and checks the top ten. CI
performs no model download, Python installation, live embedding or production
access.

## Measured ranks

All ranks measured over **31,064 Geneva verses** on 2026-12-09 (1 is best).
The union of 143 candidates retains every preceding verse for all the
reported target ranks (maximum rank 69), so the CI fixture reproduces all
of them exactly.

| Query / target | Main cosine | Normalized embedding | Hybrid | Acceptance |
| --- | ---: | ---: | ---: | ---: |
| do not be anxious about tomorrow / Matthew 6:34 | 24 | **6** | 69 | ≤5 |
| the Lord is my shepherd / Psalm 23:1 | 46 | **1** | 2 | ≤3 |
| love your enemies / Matthew 5:44 | **1** | **1** | 2 | either ≤5 |
| love your enemies / Luke 6:27 | 4 | 2 | **1** | either ≤5 |

A separate native SQLite run inserted all 31,064 original vectors into the same
`vec0` schema and used main’s partitioned nearest-neighbor SQL with k=50.
It confirmed all three baseline top-five lists and all four target ranks.

The main cosine top five for the first query (Matthew 24:20, Mark 13:18,
Psalm 91:5, Ecclesiastes 8:13, Proverbs 4:5) **exactly matches Mira's live
observation**, as does Matthew 6:34's rank 24, despite the local
Geneva-only scope. Normalization changes 25,993 verses; its first-query
top five is Matthew 24:20, Mark 13:18, Psalm 91:5, Galatians 6:9 and
Proverbs 27:1. No approach meets all acceptance thresholds yet.

## Independent review: coverage, ablation and held-out queries

The [review of 5408fbb](https://github.com/gobha-me/machaira/pull/445#issuecomment-7564243397)
independently verified the public module/model/tokenizer hashes, re-embedded
the three queries and 48 random verses, and reproduced the full-corpus ranks
and CI test. The reviewer found that the map includes target-verse spellings,
so the headline improvements overstate what can be inferred about a general,
query-independent normalizer.

Frequency is the number of distinct corpus verses containing the
case-insensitive whole word. There are 183 map entries; the median across
all entries (including absent ones) is 139 verses. Rank is one plus the
number of entries with strictly greater frequency. The following counts
and filter sizes were also confirmed against the local extracted corpus:

| Entry | Target | Verses | Frequency rank (of 183) |
| --- | --- | ---: | ---: |
| `griefe` | Matthew 6:34 | 22 | 144 |
| `shepheard` | Psalm 23:1 | 32 | 133 |
| `ynough` | Matthew 6:34 | 34 | 131 |
| `morowe` | Matthew 6:34 | 71 | 114 |

The reviewer fixed the frequency thresholds before re-embedding and kept
only map entries present in at least the specified number of verses. These
are the reviewer's independently measured ablation ranks, not a second
inference run performed by this PR's author:

| Target | Baseline | Full curated map | ≥50 verses (121 entries) | ≥100 verses (103 entries) |
| --- | ---: | ---: | ---: | ---: |
| Matthew 6:34 | 24 | 6 | 11 | 18 |
| Psalm 23:1 | 46 | 1 | 37 | 38 |
| Matthew 5:44 | 1 | 1 | 1 | 1 |
| Luke 6:27 | 4 | 2 | 2 | 2 |

Without the rare target forms, the two failing queries improve much less.
In particular, Psalm 23:1's 46→1 result depends almost entirely on covering
`shepheard`. The spelling is legitimate; that dependency is precisely why
the full map's measured gains do not establish generalization.

The reviewer also selected twelve well-known modern-phrasing queries
in advance, none from #351, and measured them with the exact committed map:

| Held-out query | Baseline rank | Normalized rank |
| --- | ---: | ---: |
| love is patient, love is kind (1 Cor 13:4) | 1066 | 1 |
| for God so loved the world that he gave his only Son (John 3:16) | 3 | 1 |
| I am the way, the truth, and the life (John 14:6) | 1 | 2 |
| do not worry about your life, what you will eat | 2 | 2 |
| come to me, all who are weary and burdened | 1 | 1 |
| I can do all things through Christ who strengthens me | 1 | 1 |
| the wages of sin is death | 1 | 1 |
| trust in the Lord with all your heart | 3 | 3 |
| be still and know that I am God | 1 | 1 |
| faith is the assurance of things hoped for | 1 | 1 |
| blessed are the poor in spirit | 1 | 1 |
| your word is a lamp to my feet | 1 | 1 |

The held-out rankings were identical for the ≥50 and ≥100 maps: the large
1 Corinthians 13:4 gain comes from the common spelling `loue` (301 verses).
This is encouraging evidence for the direction, but coverage matters and
the small held-out set is not a broad quality guarantee. The ablation
and held-out results are attributed review evidence; the committed
143-candidate CI fixture remains the original measurement record, unchanged.

## Recommendation for PO review

Evaluate **query-independent normalization before embedding** in the
next slice; do not ship the hand-curated demonstration map. A rule-based
Early Modern orthographic approach (u/v, i/j, final -e, -nesse and doubled
consonants, with an exception list), or a map derived mechanically from
corpus statistics, should be selected in review and tested against a
larger held-out query set fixed before choosing rules. The results support
that direction but do not establish its production quality; the curated map
still misses Matthew 6:34's ≤5 acceptance threshold (rank 6). It would
require an opt-in rebuild, with no additional calls at search time.
The tested hybrid regresses Matthew 6:34 (24→69); do not ship it based on
this measurement. No production ranking changes until the PO chooses the
approach and the acceptance criteria are met.
