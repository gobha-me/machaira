#!/usr/bin/env python3
"""Offline, pinned-model measurement; never called by CI or by the app."""
import argparse
import base64
import collections
import hashlib
import json
import math
import pathlib
import re
import time

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

MODEL_SHA = '9bc579acdba21c253c62a9bf866891355a63ffa3442b52c8a37d75b2ccb91848'
TOKENIZER_SHA = 'd241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66'
QUERIES = [
    ('do not be anxious about tomorrow', ['Matt.6.34']),
    ('the Lord is my shepherd', ['Ps.23.1']),
    ('love your enemies', ['Matt.5.44', 'Luke.6.27']),
]

# Hand-curated demonstration map, fixed before measuring ranks. It includes
# known spellings in the acceptance verses as well as frequent corpus forms;
# it is NOT a query-independent normalizer. There are no verse-conditional
# replacements or synonym expansions. Apply to passage text only, not the
# reference prefix. Preserve this map for reproduction, not production use.
SPELLINGS = dict(pair.split(':') for pair in '''
vnto:unto haue:have vpon:upon vp:up sonne:son sonnes:sons hee:he shalbe:shall_be
euen:even vs:us euery:every goe:go dauid:david downe:down doe:do saide:said
sayd:said sayde:said iesus:jesus giue:give ouer:over beholde:behold citie:city
nowe:now iudah:judah wil:will tooke:took againe:again dayes:days
heare:hear yee:ye heauen:heaven heauens:heavens eate:eat lande:land mee:me
hundreth:hundred owne:own giuen:given offring:offering offrings:offerings
gaue:gave bee:be seruant:servant seruants:servants speake:speak selfe:self
selues:selves yeere:year yeeres:years feare:fear knowe:know morowe:morrow
morrowe:morrow morow:morrow shepheard:shepherd shepheards:shepherds loue:love
loued:loved loueth:loveth louing:loving louers:lovers ynough:enough griefe:grief
blesse:bless iohn:john ierusalem:jerusalem ioseph:joseph
iacob:jacob iames:james ioshua:joshua iob:job iordan:jordan iewes:jews
iudgement:judgment iudge:judge iudges:judges iudged:judged liue:live liued:lived
liuing:living liues:lives euill:evil euil:evil deuill:devil
deuil:devil deliuer:deliver deliuered:delivered deliuerance:deliverance
sauiour:saviour saluation:salvation saued:saved saue:save shew:show shewed:showed
sheweth:showeth trueth:truth
forme:form sinne:sin sinnes:sins sunne:sun moone:moon beloued:beloved
aboue:above aforesayd:aforesaid vnder:under vnderstand:understand
vnderstood:understood vtter:utter vtterly:utterly serue:serve serued:served
seruice:service obserue:observe obserued:observed receiue:receive receiued:received
conceiue:conceive conuersation:conversation couenant:covenant couenants:covenants
couer:cover couered:covered diuided:divided diuide:divide diuerse:diverse
diuers:divers driue:drive droue:drove leaue:leave leauing:leaving
remoue:remove remoued:removed prouide:provide prouided:provided
proue:prove moue:move moued:moved ouen:oven seauen:seven seuen:seven
seuenth:seventh eleuen:eleven twelue:twelve foure:four fiue:five
waxe:wax warre:war warres:wars sworde:sword worde:word wordes:words
houre:hour houres:hours childe:child chiefe:chief golde:gold siluer:silver
woorde:word goodnesse:goodness righteousnesse:righteousness darkenesse:darkness
wickednesse:wickedness holinesse:holiness wildernesse:wilderness
greatnesse:greatness mercie:mercy pitie:pity glorie:glory victorie:victory
majestie:majesty countrey:country countreys:countries countrie:country
flie:fly flieing:flying crie:cry crieing:crying
praie:pray praied:prayed praier:prayer psalme:psalm psalmes:psalms
'''.split())
# The case-insensitive word map includes no identity replacements.
SPELLINGS = {k.lower(): v.lower().replace('_', ' ') for k, v in SPELLINGS.items() if k.lower() != v.lower()}
WORD = re.compile(r'[A-Za-z]+')
STOPWORDS = set('a an the of to in and or but is are be do does about my your it you i he she they'.split())


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def normalize(text):
    def replace(match):
        word = match[0]
        updated = SPELLINGS.get(word.lower())
        if updated is None:
            return word
        if word.isupper():
            return updated.upper()
        if word[0].isupper():
            return updated[0].upper() + updated[1:]
        return updated
    return WORD.sub(replace, text)


def encode(session, tokenizer, texts, label):
    output = np.empty((len(texts), 768), dtype='<f4')
    encoded = []
    for start in range(0, len(texts), 2048):
        encoded += tokenizer.encode_batch(texts[start:start + 2048])
    order = sorted(range(len(texts)), key=lambda i: (len(encoded[i].ids), i))
    started = time.monotonic()
    for offset in range(0, len(order), 64):
        ids = order[offset:offset + 64]
        width = max(len(encoded[i].ids) for i in ids)
        fields = {}
        for name, attr in [('input_ids', 'ids'), ('attention_mask', 'attention_mask'), ('token_type_ids', 'type_ids')]:
            fields[name] = np.array([list(getattr(encoded[i], attr)) + [0] * (width - len(encoded[i].ids)) for i in ids], dtype='int64')
        # Official BGE v1.5 CLS pooling, unit-normalized float32. Raw queries
        # match the application's requestEmbeddings input (no query prefix).
        embeddings = session.run(['last_hidden_state'], fields)[0][:, 0, :]
        output[ids] = embeddings / np.linalg.norm(embeddings, axis=1, keepdims=True)
        if offset % 2048 == 0:
            print(f'{label}: {min(offset + 64, len(order))}/{len(order)} ({time.monotonic() - started:.1f}s)', flush=True)
    return output


def tokens(text):
    return WORD.findall(text.lower())


def bm25(texts, query):
    terms = set(tokens(query)) - STOPWORDS
    docs = [collections.Counter(tokens(text)) for text in texts]
    lengths = np.array([sum(doc.values()) for doc in docs], dtype=np.float64)
    mean = float(lengths.mean())
    weights = {}
    scores = np.zeros(len(docs), dtype=np.float64)
    for term in sorted(terms):
        freq = np.array([doc[term] for doc in docs], dtype=np.float64)
        df = int((freq > 0).sum())
        weight = math.log(1 + (len(docs) - df + 0.5) / (df + 0.5))
        weights[term] = weight
        scores += weight * freq * 2.2 / (freq + 1.2 * (0.25 + 0.75 * lengths / mean))
    maximum = float(scores.max())
    return scores / maximum if maximum else scores, {'idf': weights, 'meanLength': mean, 'maximum': maximum}


def b64(vector):
    return base64.b64encode(np.asarray(vector, dtype='<f4').tobytes()).decode('ascii')


def main():
    parser = argparse.ArgumentParser()
    for name in ['corpus', 'model', 'tokenizer', 'output', 'cache-dir']:
        parser.add_argument('--' + name, type=pathlib.Path, required=True)
    parser.add_argument('--threads', type=int, default=8)
    args = parser.parse_args()
    assert sha(args.model) == MODEL_SHA
    assert sha(args.tokenizer) == TOKENIZER_SHA
    corpus = json.loads(args.corpus.read_text())
    chunks = corpus['chunks']
    assert corpus['module'] == 'Geneva1599' and len(chunks) == 31064 and corpus['skippedEmptyCount'] == 40
    refs = [f"{c['book']}.{c['chapter']}.{c['verse']}" for c in chunks]
    assert len(set(refs)) == len(chunks)
    original = [c['content'].strip() for c in chunks]
    normalized = [normalize(v) for v in original]
    prefixes = [f"{c['bookName']} {c['chapter']}:{c['verse']}\n" for c in chunks]
    assert all(len(p + v) < 18000 for p, v in zip(prefixes, original))
    args.cache_dir.mkdir(parents=True, exist_ok=True)
    options = ort.SessionOptions()
    options.intra_op_num_threads = args.threads
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(args.model), sess_options=options, providers=['CPUExecutionProvider'])
    tokenizer = Tokenizer.from_file(str(args.tokenizer))
    tokenizer.enable_truncation(max_length=512)
    tokenizer.no_padding()

    def cached(texts, label):
        signature = hashlib.sha256(json.dumps([MODEL_SHA, TOKENIZER_SHA, texts], ensure_ascii=False).encode()).hexdigest()
        cache = args.cache_dir / f'{label}-{signature}.npy'
        if cache.exists():
            return np.load(cache, allow_pickle=False)
        data = encode(session, tokenizer, texts, label)
        np.save(cache, data, allow_pickle=False)
        return data

    raw = cached([p + v for p, v in zip(prefixes, original)], 'original')
    changed = [i for i, (a, b) in enumerate(zip(original, normalized)) if a != b]
    print(f'Normalized text changes {len(changed)}/{len(chunks)} verses', flush=True)
    modern = raw.copy()
    modern[changed] = cached([prefixes[i] + normalized[i] for i in changed], 'normalized')
    qvectors = cached([q for q, _ in QUERIES], 'queries')
    candidates = set()
    queries = []
    # Fixed candidate prefix cap keeps the committed fixture compact. Full
    # corpus ranks are always measured separately; rank verification in CI
    # is exact through the included prefix, and a lower bound beyond it.
    for qindex, (text, targets) in enumerate(QUERIES):
        query = qvectors[qindex]
        lexical, metadata = bm25(normalized, text)
        baseline = raw @ query
        scores = {'baseline': baseline, 'normalized': modern @ query, 'hybrid': 0.8 * baseline + 0.2 * lexical}
        report = {'text': text, 'targets': targets, 'vector': b64(query), 'lexical': metadata, 'ranks': {}, 'top10': {}, 'verifiedThrough': {}}
        for method, score in scores.items():
            order = np.argsort(-score, kind='stable')
            ranks = {ref: int(np.flatnonzero(order == refs.index(ref))[0]) + 1 for ref in targets}
            prefix = min(120, max(10, max(ranks.values())))
            candidates.update(int(i) for i in order[:prefix])
            candidates.update(refs.index(ref) for ref in targets)
            report['ranks'][method] = ranks
            report['top10'][method] = [refs[int(i)] for i in order[:10]]
            report['verifiedThrough'][method] = prefix
            print(text, method, ranks, 'top5', report['top10'][method][:5], flush=True)
        queries.append(report)
    fixture = {
        'model': {'id': 'BAAI/bge-base-en-v1.5', 'revision': 'a5beb1e3e68b9ab74eb54cfd186867f64f240e1a', 'sha256': MODEL_SHA, 'tokenizerSha256': TOKENIZER_SHA, 'dimension': 768},
        'corpus': {'module': corpus['module'], 'verses': len(chunks), 'skippedEmptyCount': corpus['skippedEmptyCount'], 'sha256': sha(args.corpus)},
        'normalizationMap': SPELLINGS, 'changedVerses': len(changed), 'queries': queries,
        'candidates': [
            {'ref': refs[i], 'ordinal': i, 'content': original[i], 'normalizedContent': normalized[i], 'original': b64(raw[i]), 'normalized': b64(modern[i])}
            for i in sorted(candidates)
        ]
    }
    args.output.write_text(json.dumps(fixture, ensure_ascii=False, indent=2) + '\n')
    print('Fixed candidate vectors:', len(candidates), 'fixture bytes:', args.output.stat().st_size, flush=True)


if __name__ == '__main__':
    main()
