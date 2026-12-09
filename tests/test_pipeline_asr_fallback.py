import json

from err2text import pipeline
from err2text.config import Settings
from err2text.models import MediaItem, RunContext, SpeakerSpan, UrlType


def test_asr_and_diarization_run_as_separate_pipelines(tmp_path, monkeypatch) -> None:
    item = MediaItem(
        index=1,
        title="Näide",
        canonical_url="https://vod.err.ee/dash/etvsaated/a962c8ad3fb94943730e19f677191892/4/v/manifest.mpd",
        vod_id="a962c8ad3fb94943730e19f677191892",
        media_type="video",
    )
    monkeypatch.setattr(pipeline, "classify_url", lambda url: UrlType.ERR_ARTICLE)
    monkeypatch.setattr(pipeline, "ytdlp_metadata", lambda url: {"title": "Näide"})
    monkeypatch.setattr(pipeline, "err_vod_items_from_metadata", lambda metadata: ([], {}))
    monkeypatch.setattr(
        pipeline,
        "resolve_err_article_sources",
        lambda url: ([item], {item.vod_id: "4"}, {}),
    )

    def fake_download_audio(url, output_path) -> None:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(b"wave")

    monkeypatch.setattr(pipeline, "download_audio", fake_download_audio)
    spans = [SpeakerSpan("SPEAKER_00", 0.0, 2.0), SpeakerSpan("SPEAKER_01", 2.0, 4.0)]
    monkeypatch.setattr(
        pipeline,
        "diarize",
        lambda *args: (spans, {"segments": [
            {"speaker_id": span.speaker_id, "start": span.start, "end": span.end}
            for span in spans
        ]}),
    )
    monkeypatch.setattr(
        pipeline,
        "transcribe_audio",
        lambda *args, **kwargs: {"segments": [{"words": [
            {"start": 0.0, "end": 1.0, "text": " Tere"},
            {"start": 1.0, "end": 2.0, "text": " õhtust."},
            {"start": 2.0, "end": 3.0, "text": " Tere"},
            {"start": 3.0, "end": 4.0, "text": " teile."},
        ]}]},
    )
    config = Settings(repo_root=tmp_path / "repo", runtime_root=tmp_path / "runtime", torch_threads=3)
    process_output = tmp_path / "process-165"
    asr_context = RunContext(
        source_url="https://www.err.ee/example",
        output_dir=str(process_output),
        work_key="operation-39",
    )

    asr_prepared = pipeline.prepare_media(asr_context, config, allow_missing_vtt=True)
    asr_result_dir = pipeline.complete_asr(asr_prepared, asr_context, config)

    resolver = json.loads((asr_result_dir / "resolver.json").read_text(encoding="utf-8"))
    assert resolver["transcription_source"] == "ASR"
    assert resolver["vtt_url"] is None
    assert (asr_result_dir / "original.vtt").exists()
    assert (asr_result_dir / "asr_transcript.json").exists()
    assert (asr_result_dir / "normalized.vtt").exists()
    assert (asr_result_dir / "asr_run_metadata.json").exists()
    assert not (asr_result_dir / "run_metadata.json").exists()
    assert "Saate transkriptsioon on loodud AI abil" in (
        asr_result_dir / "original.vtt"
    ).read_text(encoding="utf-8")
    assert not (asr_result_dir / "speakers.json").exists()
    assert not (asr_result_dir / "transcript.json").exists()
    normalized_before = (asr_result_dir / "normalized.vtt").read_bytes()

    diarization_context = RunContext(
        source_url="https://www.err.ee/example",
        output_dir=str(process_output),
        work_key="operation-40",
    )
    diarization_prepared = pipeline.prepare_diarization_media(
        diarization_context,
        config,
        item,
        asr_result_dir / "normalized.vtt",
    )
    result_dir = pipeline.complete_diarization(diarization_prepared, diarization_context, config)
    transcript = json.loads((result_dir / "transcript.json").read_text(encoding="utf-8"))
    speech = [
        segment for segment in transcript["segments"]
        if not segment["text"].startswith("Saate transkriptsioon on loodud")
    ]
    assert [segment["text"] for segment in speech] == ["Tere õhtust. Tere teile."]
    assert transcript["pipeline"]["transcription_source"] == "NORMALIZED_VTT"
    assert (result_dir / "normalized.vtt").read_bytes() == normalized_before
    assert asr_result_dir == result_dir == process_output
