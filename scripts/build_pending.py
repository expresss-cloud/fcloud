"""Builds data/pending.csv.gz: ONE small nationwide file holding only the carriers whose authority is
'Pending cancellation', read from the state files already in the data folder. The dashboard shows it
when no state is selected and uses it for the daily statistics. Usage: python scripts/build_pending.py [data_dir]"""
import csv, gzip, os, sys


def build(out):
    path, n, w = os.path.join(out, "pending.csv.gz"), 0, None
    files = sorted(f for f in os.listdir(out) if f.endswith(".csv.gz") and f != "pending.csv.gz")
    with gzip.open(path + ".tmp", "wt", newline="", encoding="utf-8") as o:
        for fn in files:
            with gzip.open(os.path.join(out, fn), "rt", newline="", encoding="utf-8") as i:
                rd = csv.DictReader(i)
                if w is None:
                    w = csv.DictWriter(o, fieldnames=rd.fieldnames, extrasaction="ignore")
                    w.writeheader()
                for r in rd:
                    if r.get("authority_status") == "Pending cancellation":
                        w.writerow(r)
                        n += 1
    os.replace(path + ".tmp", path)
    print(f"pending.csv.gz: {n} carriers with authority pending cancellation, all states")
    return n


if __name__ == "__main__":
    build(sys.argv[1] if len(sys.argv) > 1 else "data")
