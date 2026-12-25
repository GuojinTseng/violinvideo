"""Standalone CPU FP32 Page-OMR test runner (not app integration)."""

import argparse
import inspect
import os
from pathlib import Path
import time


ROOT = Path(__file__).resolve().parent
CHECKPOINT = "tobiashornbogen/page-omr-a1-kern"


def load_model():
    os.environ["HF_HOME"] = str(ROOT / ".cache" / "huggingface")
    # Model downloads belong to the installer. Inference must be local.
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["CUDA_VISIBLE_DEVICES"] = ""

    import torch
    from omr.utils.hub import load_from_hub

    torch.set_num_threads(min(8, os.cpu_count() or 1))
    started = time.monotonic()
    kwargs = {}
    if "device" in inspect.signature(load_from_hub).parameters:
        kwargs["device"] = "cpu"
    model, tokenizer, processor, _config = load_from_hub(CHECKPOINT, **kwargs)
    model = model.to(device="cpu", dtype=torch.float32).eval()
    for param in model.parameters():
        if param.device.type != "cpu" or (param.is_floating_point() and param.dtype != torch.float32):
            raise RuntimeError("Expected all model parameters on CPU in FP32.")
    print(f"Loaded {CHECKPOINT} on CPU FP32 in {time.monotonic() - started:.1f}s", flush=True)
    return model, tokenizer, processor


def recognize_page(page, loaded, max_length=3072):
    import torch
    from omr.inference.postprocess import postprocess_output
    from omr.inference.repair import repair_kern_prediction
    model, tokenizer, processor = loaded
    pixel_values = processor(page.convert("RGB"), return_tensors="pt")["pixel_values"]
    started = time.monotonic()
    with torch.inference_mode():
        ids = model.generate(pixel_values.to(device="cpu", dtype=torch.float32), max_length=max_length)
    tokens = ids[0].tolist()
    raw = tokenizer.decode(tokens, skip_special_tokens=True)
    kern = repair_kern_prediction(postprocess_output(raw))
    if not kern.strip():
        raise RuntimeError("Empty model output; no result written.")
    truncated = len(tokens) >= max_length
    if truncated:
        print("WARNING: generation reached the configured limit; transcription may be incomplete.", flush=True)
    return kern, truncated, time.monotonic() - started


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", nargs="?", type=Path, help="One printed score page (PNG/JPEG)")
    parser.add_argument("--output", type=Path, help="Output Humdrum kern file")
    parser.add_argument("--max-length", type=int, default=3072)
    parser.add_argument("--check-model", action="store_true", help="Check model loading only")
    args = parser.parse_args()
    if not args.check_model and (args.image is None or not args.image.is_file()):
        parser.error("Provide a readable score image, or --check-model.")
    if not args.check_model and args.output is None:
        args.output = args.image.with_suffix(".krn")
    if args.output and args.output.exists():
        parser.error(f"Refusing to overwrite existing path: {args.output}")
    if args.max_length < 2:
        parser.error("--max-length must be at least 2")
    loaded = load_model()
    if args.check_model:
        return
    from PIL import Image
    with Image.open(args.image) as page:
        kern, _, elapsed = recognize_page(page, loaded, args.max_length)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    # The recognizer's raw candidate must be validated against the original score.
    with args.output.open("x", encoding="utf-8") as result:
        result.write(kern)
    print(f"Candidate written to {args.output} ({elapsed:.1f}s). Verify against the score.", flush=True)


if __name__ == "__main__":
    main()
