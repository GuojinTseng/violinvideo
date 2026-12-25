"""Local worker: one image or selected PDF page to a reviewable score candidate."""
import argparse
import base64
import contextlib
import io
import json
import sys
from pathlib import Path

from PIL import Image, ImageOps
from run_page_omr import load_model, recognize_page, CHECKPOINT


def read_page(path, number):
    with path.open("rb") as source:
        pdf = source.read(5) == b"%PDF-"
    if pdf:
        import pypdfium2 as pdfium
        doc = pdfium.PdfDocument(str(path))
        try:
            count = len(doc)
            if not 1 <= number <= count:
                raise ValueError(f"PDF 共 {count} 页，请选择有效页码。")
            page = doc[number - 1]
            try:
                w, h = page.get_size()
                scale = min(300 / 72, 3000 / max(w, h))
                bitmap = page.render(scale=scale)
                try:
                    image = bitmap.to_pil().convert("RGB").copy()
                finally:
                    bitmap.close()
            finally:
                page.close()
        finally:
            doc.close()
        return image, count
    if number != 1:
        raise ValueError("图片仅支持第 1 页。")
    with Image.open(path) as original:
        if original.format not in {"PNG", "JPEG", "WEBP", "TIFF", "BMP"}:
            raise ValueError("请选择 PNG、JPEG、WebP、TIFF、BMP 或 PDF 文件。")
        if original.width * original.height > 40_000_000:
            raise ValueError("图片超过 4000 万像素，请先缩小。")
        image = ImageOps.exif_transpose(original).convert("RGBA")
        white = Image.new("RGBA", image.size, "white")
        white.alpha_composite(image)
        return white.convert("RGB"), 1


def parse_candidate(kern):
    from mcr import parse_kern_to_score
    score = parse_kern_to_score(kern)
    events = [{
        "measure": e.measure_index + 1, "staff": e.staff, "voice": e.voice_hint,
        "midi": e.midi_pitch, "onset": float(e.onset_in_measure),
        "duration": float(e.duration), "onsetFraction": str(e.onset_in_measure),
        "durationFraction": str(e.duration),
        "grace": e.grace_flag, "tieOpen": e.tie_open, "tieClose": e.tie_close,
        "token": e.raw_token,
    } for e in score.events]
    if not events:
        raise ValueError("未识别出可用音符，请检查图片是否清晰、完整。")
    return {
        "events": events, "measures": len(score.measures), "staves": score.staff_count,
        "headers": [{"measure": h.measure_index + 1, "staff": h.staff,
                     "type": h.token_type, "value": h.value} for h in score.header_events],
        "warnings": list(dict.fromkeys(score.parser_warnings + score.quality_report.flags)),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("file", type=Path)
    parser.add_argument("--page", type=int, default=1)
    args = parser.parse_args()
    try:
        with contextlib.redirect_stdout(sys.stderr):
            image, count = read_page(args.file, args.page)
            kern, truncated, elapsed = recognize_page(image, load_model())
            result = parse_candidate(kern)
            preview = image.copy()
            preview.thumbnail((1800, 1800))
            buffer = io.BytesIO()
            preview.save(buffer, "PNG")
        result.update(model=CHECKPOINT, kern=kern, truncated=truncated,
                      seconds=round(elapsed, 2), page=args.page, pages=count,
                      preview="data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode())
        print(json.dumps(result, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": str(exc)[:400]}, ensure_ascii=False))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
