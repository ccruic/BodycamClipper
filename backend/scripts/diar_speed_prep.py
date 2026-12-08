import io, json, sys
import numpy as np, soundfile as sf, pyarrow.parquet as pq
D = sys.argv[1]
def take(parquet, rows, start, dur, prefix):
    t = pq.read_table(parquet).to_pylist()
    for i in rows:
        r = t[i]
        a, sr = sf.read(io.BytesIO(r["audio"]["bytes"]), dtype="float32")
        if a.ndim > 1: a = a.mean(1)
        assert sr == 16000
        s0 = start; s1 = min(start + dur, len(a) / sr)
        seg = a[int(s0 * sr):int(s1 * sr)]
        ref = [(max(s, s0) - s0, min(e, s1) - s0, k) for s, e, k in zip(r["timestamps_start"], r["timestamps_end"], r["speakers"]) if e > s0 and s < s1]
        name = f"{prefix}{i}"
        sf.write(f"{D}/clips/{name}.wav", seg, sr)
        json.dump(ref, open(f"{D}/clips/{name}.json", "w"))
        print(name, f"{(s1-s0)/60:.1f} min", len({k for *_, k in ref}), "speakers", len(ref), "turns")
take(f"{D}/data/sdm/test-00000-of-00003.parquet", [0, 1], 300, 360, "ami")
t = pq.read_table(f"{D}/data/data/dev-00000-of-00005.parquet", columns=["timestamps_end", "speakers"]).to_pylist()
cands = [i for i, r in enumerate(t) if 240 < max(r["timestamps_end"]) and len(set(r["speakers"])) >= 3]
print("vox candidates", [(i, round(max(t[i]["timestamps_end"])), len(set(t[i]["speakers"]))) for i in cands][:10])
take(f"{D}/data/data/dev-00000-of-00005.parquet", cands[:2], 0, 360, "vox")
