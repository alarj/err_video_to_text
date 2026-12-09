from __future__ import annotations

import json

from app.services import transcript_input


def test_err_vtt_input_publishes_canonical_artifacts(tmp_path, monkeypatch) -> None:
    raw = b"WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nTere.\n"
    monkeypatch.setattr(transcript_input, "download_bytes", lambda url: raw)

    paths = transcript_input.prepare_err_vtt_input(
        tmp_path,
        source_url="https://www.err.ee/example",
        selected_media={"index": 1, "canonical_url": "https://vod.err.ee/example"},
        assets=[
            {"asset_type": "VTT", "url": "https://www.err.ee/example.vtt"},
            {"asset_type": "VTT", "url": "https://www.err.ee/example.vtt"},
        ],
    )

    assert {path.name for path in paths} == {"original.vtt", "normalized.vtt", "resolver.json"}
    assert (tmp_path / "original.vtt").read_bytes() == raw
    assert "Tere." in (tmp_path / "normalized.vtt").read_text(encoding="utf-8")
    resolver = json.loads((tmp_path / "resolver.json").read_text(encoding="utf-8"))
    assert resolver["transcription_source"] == "VTT"
    assert resolver["vtt_url"] == "https://www.err.ee/example.vtt"
