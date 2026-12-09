from __future__ import annotations

from pathlib import Path
from typing import Any

from err2text.errors import ExitCode, PipelineError
from err2text.media import download_bytes
from err2text.output import write_json
from err2text.subtitles.normalize import decode_vtt
from err2text.subtitles.parser import parse_vtt


def prepare_err_vtt_input(
    output_dir: Path,
    *,
    source_url: str,
    selected_media: dict[str, Any],
    assets: list[dict[str, Any]],
) -> list[Path]:
    """Publish the canonical diarization input before its ORDS job exists."""
    if output_dir.exists() and any(output_dir.iterdir()):
        raise PipelineError(
            ExitCode.INVALID_ARGUMENT,
            "Process output directory already contains files",
            {"output_dir": str(output_dir)},
        )
    vtt_url = _vtt_url(assets)
    raw = download_bytes(vtt_url)
    normalized = decode_vtt(raw)
    if not parse_vtt(normalized):
        raise PipelineError(ExitCode.MERGE_FAILED, "VTT contains no usable cues")
    output_dir.mkdir(parents=True, exist_ok=True)
    original_path = output_dir / "original.vtt"
    normalized_path = output_dir / "normalized.vtt"
    resolver_path = output_dir / "resolver.json"
    original_path.write_bytes(raw)
    normalized_path.write_text(normalized, encoding="utf-8")
    write_json(
        resolver_path,
        {
            "schema_version": "1.0",
            "source_url": source_url,
            "resolver_version": "0.1.0",
            "media_items": [selected_media],
            "selected_media": selected_media,
            "vtt_url": vtt_url,
            "transcription_source": "VTT",
        },
    )
    return [original_path, normalized_path, resolver_path]


def _vtt_url(assets: list[dict[str, Any]]) -> str:
    urls = list(dict.fromkeys(
        str(asset.get("url") or "").strip()
        for asset in assets
        if str(asset.get("asset_type") or "").upper() == "VTT"
        and str(asset.get("url") or "").strip()
    ))
    if len(urls) != 1:
        raise PipelineError(
            ExitCode.DOWNLOAD_FAILED,
            "Exactly one VTT asset is required",
            {"vtt_asset_count": len(urls)},
        )
    return urls[0]
