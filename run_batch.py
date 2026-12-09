"""Run many generations (different images / prompts / LoRAs / settings) with ONE model load, in the
mode the MODE environment variable picks (ref2va by default, or fl2va; see infer.py).

Usage
-----
python run_batch.py jobs/example.yaml                 # run all jobs
python run_batch.py jobs/example.yaml --only rocket   # run jobs whose name contains "rocket"
python run_batch.py jobs/example.yaml --dry-run       # just list the expanded jobs
python run_batch.py jobs/example.yaml --force         # re-run jobs that already have an mp4

Jobs file (YAML or JSON)
------------------------
name: my_test                 # batch name -> outputs/my_test/
defaults:                     # any infer.py option (dashes or underscores)
  frames: 22
  lora: [loras/lora1.safetensors:1.0]
jobs:
  - name: rocket
    image: /path/to/rocket.jpg          # str or list (image 1, image 2, ...)
    prompt: "The rocket in image 1 lifts off..."
  - name: rocket_strength
    image: /path/to/rocket.jpg
    prompt: "..."
    sweep:                              # cartesian product -> one job per combination
      lora: [[loras/lora1.safetensors:0.5], [loras/lora1.safetensors:1.0]]
      seed: [1, 2]

Each job writes outputs/<batch>/<job>.mp4 plus .png (preview frames), .json (settings + timing)
and .latents.pt. Jobs that already have an mp4 are skipped, so after a Colab crash just run the
same command again. Each finished job is copied to Drive (natural_work/outputs/<batch>/) and
appended to outputs/<batch>/results.md.
"""

import argparse
import copy
import itertools
import json
import os
import shutil
import sys
import time
import traceback

import infer as ir

DRIVE_DIR = "/content/drive/MyDrive/natural_work/outputs"
LIST_OPTIONS = ("image", "lora")


def load_jobs_file(path):
    with open(path) as f:
        if path.endswith((".yaml", ".yml")):
            import yaml
            return yaml.safe_load(f)
        return json.load(f)


def normalise(d):
    out = {}
    for k, v in (d or {}).items():
        k = k.replace("-", "_")
        if k in LIST_OPTIONS and isinstance(v, str):
            v = [v]
        out[k] = v
    return out


def expand_jobs(spec):
    defaults = normalise(spec.get("defaults"))
    jobs = []
    for i, job in enumerate(spec["jobs"]):
        job = dict(job)
        name = job.pop("name", f"job{i + 1:02d}")
        sweep = normalise(job.pop("sweep", None))
        base = {**defaults, **normalise(job)}
        if not sweep:
            jobs.append((name, base))
            continue
        keys = list(sweep)
        for combo in itertools.product(*(sweep[k] for k in keys)):
            suffix = "_".join(f"{k}-{_short(v)}" for k, v in zip(keys, combo))
            jobs.append((f"{name}__{suffix}", {**base, **normalise(dict(zip(keys, combo)))}))
    return jobs


def _short(v):
    if isinstance(v, (list, tuple)):
        v = "+".join(_short(x) for x in v) or "none"
    s = os.path.basename(str(v)).replace(".safetensors", "")
    return "".join(c if c.isalnum() or c in ".-+:" else "_" for c in s).replace(":", "@")[:40]


def job_args(parser, overrides, output):
    args = parser.parse_args([])
    for k, v in overrides.items():
        if not hasattr(args, k):
            raise ValueError(f"Unknown option '{k}' (see python infer.py --help)")
        if k in ir.PIPELINE_OPTIONS:
            raise ValueError(f"'{k}' is fixed when models load; pass it on the run_batch.py command line")
        setattr(args, k, copy.deepcopy(v))
    args.output = output
    return args


def sync_to_drive(files, batch):
    if not os.path.isdir(os.path.dirname(DRIVE_DIR)):
        return
    dst = os.path.join(DRIVE_DIR, batch)
    os.makedirs(dst, exist_ok=True)
    for f in files:
        if os.path.exists(f):
            shutil.copy2(f, dst)


def append_results(path, name, meta=None, error=None):
    new = not os.path.exists(path)
    with open(path, "a") as f:
        if new:
            f.write("| job | status | seconds | frames | steps | loras | seed | prompt |\n"
                    "|---|---|---|---|---|---|---|---|\n")
        if error:
            f.write(f"| {name} | ❌ {error[:80]} | | | | | | |\n")
        else:
            loras = ", ".join(meta["lora"]) + ("" if meta["no_turbo"] else " +turbo")
            prompt = meta["prompt"].replace("|", "/").replace("\n", " ")[:120]
            f.write(f"| {name} | ✅ | {meta['seconds']:.0f} | {meta['frames_used']} | {meta['steps_used']} "
                    f"| {loras or 'none'} | {meta['seed']} | {prompt} |\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("jobs_file")
    ap.add_argument("--only", help="Run only jobs whose name contains this text")
    ap.add_argument("--force", action="store_true", help="Re-run jobs that already have an mp4")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--outdir", default="outputs")
    ap.add_argument("--no-drive", action="store_true", help="Don't copy results to Google Drive")
    for opt in ir.PIPELINE_OPTIONS:  # model-load options, shared by all jobs
        a = next(a for a in ir.build_parser()._actions if a.dest == opt)
        kw = dict(help=a.help, default=a.default)
        if a.option_strings and isinstance(a, argparse._StoreTrueAction):
            kw["action"] = "store_true"
        else:
            kw.update(choices=a.choices, type=a.type)
        ap.add_argument(a.option_strings[0], **kw)
    cli = ir.apply_defaults(ap.parse_args())

    spec = load_jobs_file(cli.jobs_file)
    batch = spec.get("name") or os.path.splitext(os.path.basename(cli.jobs_file))[0]
    jobs = [(n, o) for n, o in expand_jobs(spec) if not cli.only or cli.only in n]
    outdir = os.path.join(cli.outdir, batch)
    parser = ir.build_parser()

    plan = []
    for name, overrides in jobs:
        args = job_args(parser, overrides, os.path.join(outdir, name + ".mp4"))
        for opt in ir.PIPELINE_OPTIONS:  # shared by all jobs; also recorded in each job's .json
            setattr(args, opt, getattr(cli, opt))
        try:
            ir.apply_defaults(args)  # job keys (e.g. ref_short_edge) override the GPU type
        except ValueError as e:  # e.g. aspect_ratio image with a missing image
            sys.exit(f"Job '{name}': {e}")
        done = os.path.exists(args.output) and not cli.force
        plan.append((name, args, done))
        print(f"{'[done] ' if done else '       '}{name}: frames={ir.align_frame_count(args.frames)} "
              f"quality={args.quality} steps={args.steps} "
              f"loras={args.lora}{'' if args.no_turbo else ' +turbo'} images={args.image} prompt={args.prompt!r:.80}")
    todo = [p for p in plan if not p[2]]
    print(f"\n{len(todo)} to run, {len(plan) - len(todo)} already done -> {outdir}/")
    if cli.dry_run or not todo:
        return

    for name, args, _ in todo:  # validate inputs before the slow model load
        if not args.prompt:
            sys.exit(f"Job '{name}' has no prompt")
        for p in args.image + [x for x in (args.video, args.audio) if x]:
            if not os.path.exists(p):
                sys.exit(f"Job '{name}': file not found: {p}")

    ir.setup_env(cli)
    pipe = ir.load_models(cli)
    os.makedirs(outdir, exist_ok=True)
    results = os.path.join(outdir, "results.md")
    shutil.copy2(cli.jobs_file, outdir)

    for i, (name, args, _) in enumerate(todo, 1):
        print(f"\n=== [{i}/{len(todo)}] {name} ===")
        base = os.path.splitext(args.output)[0]
        try:
            meta = ir.generate(pipe, args)
            append_results(results, name, meta)
        except Exception as e:
            traceback.print_exc()
            append_results(results, name, error=f"{type(e).__name__}: {e}")
            if "out of memory" in str(e).lower():
                import torch
                torch.cuda.empty_cache()
        if not cli.no_drive:
            sync_to_drive([base + ext for ext in (".mp4", ".png", ".json", ".latents.pt")]
                          + [results, os.path.join(outdir, os.path.basename(cli.jobs_file))], batch)
    print(f"\nDone. Results: {results}")


if __name__ == "__main__":
    t0 = time.time()
    main()
    print(f"Total {time.time() - t0:.0f}s")
