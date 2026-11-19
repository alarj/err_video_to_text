from __future__ import annotations

import importlib.metadata
import os
import resource
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from err2text.errors import ExitCode, PipelineError
from err2text.models import Cue, SpeakerSpan


MODEL_ID = "TalTechNLP/whisper-large-v3-turbo-et-verbatim-2604"
MODEL_REVISION = "310c550922fc1d1bebf3fad41f9b33ede6652bdc"
MODEL_SUBFOLDER = "ct2"
COMPUTE_TYPE = "int8"
LANGUAGE = "et"
BEAM_SIZE = 5

_TARGET_MIN_SECONDS = 4.0
_TARGET_MAX_SECONDS = 7.0
_HARD_MAX_SECONDS = 10.0
_PAUSE_SPLIT_SECONDS = 1.0


def transcribe_audio(audio_path: Path, *, cpu_threads: int, hf_cache: Path) -> dict[str, Any]:
    """Transcribe Estonian speech with the pinned TalTechNLP verbatim model."""
    try:
        from faster_whisper import WhisperModel
        from huggingface_hub import snapshot_download
    except Exception as error:
        raise PipelineError(
            ExitCode.ASR_FAILED,
            "Could not initialize Estonian speech recognition",
            {"type": type(error).__name__},
        ) from error

    started_at = datetime.now(timezone.utc)
    started = time.perf_counter()
    try:
        hf_cache.mkdir(parents=True, exist_ok=True)
        snapshot = snapshot_download(
            repo_id=MODEL_ID,
            revision=MODEL_REVISION,
            cache_dir=hf_cache,
            allow_patterns=[f"{MODEL_SUBFOLDER}/*"],
            token=os.environ.get("HF_TOKEN") or None,
        )
        model_path = str(Path(snapshot) / MODEL_SUBFOLDER)
        model_load_started = time.perf_counter()
        model = WhisperModel(
            model_path,
            device="cpu",
            compute_type=COMPUTE_TYPE,
            cpu_threads=max(1, cpu_threads),
            num_workers=1,
        )
        model_load_seconds = time.perf_counter() - model_load_started
        transcription_started = time.perf_counter()
        generated_segments, info = model.transcribe(
            str(audio_path),
            language=LANGUAGE,
            beam_size=BEAM_SIZE,
            word_timestamps=True,
            vad_filter=False,
            condition_on_previous_text=False,
        )
        segments = []
        for index, segment in enumerate(generated_segments):
            words = [
                {
                    "start": round(float(word.start), 3),
                    "end": round(float(word.end), 3),
                    "text": str(word.word),
                    "probability": round(float(word.probability), 5),
                }
                for word in (segment.words or [])
                if word.start is not None and word.end is not None and str(word.word).strip()
            ]
            text = str(segment.text).strip()
            if not text and not words:
                continue
            segments.append(
                {
                    "id": f"asr_seg_{index:06d}",
                    "start": round(float(segment.start), 3),
                    "end": round(float(segment.end), 3),
                    "text": text,
                    "avg_logprob": round(float(segment.avg_logprob), 5),
                    "no_speech_prob": round(float(segment.no_speech_prob), 5),
                    "words": words,
                }
            )
        transcription_seconds = time.perf_counter() - transcription_started
    except PipelineError:
        raise
    except Exception as error:
        raise PipelineError(
            ExitCode.ASR_FAILED,
            "Estonian speech recognition failed",
            {"type": type(error).__name__},
        ) from error

    audio_duration = float(info.duration)
    usage = resource.getrusage(resource.RUSAGE_SELF)
    return {
        "schema_version": "1.0",
        "created_at": started_at.isoformat().replace("+00:00", "Z"),
        "model": {
            "id": MODEL_ID,
            "revision": MODEL_REVISION,
            "subfolder": MODEL_SUBFOLDER,
            "runtime": "faster-whisper",
            "runtime_version": importlib.metadata.version("faster-whisper"),
            "device": "cpu",
            "compute_type": COMPUTE_TYPE,
            "language": LANGUAGE,
            "cpu_threads": max(1, cpu_threads),
            "beam_size": BEAM_SIZE,
            "word_timestamps": True,
        },
        "detected_language": info.language,
        "language_probability": round(float(info.language_probability), 5),
        "performance": {
            "model_load_seconds": round(model_load_seconds, 3),
            "transcription_seconds": round(transcription_seconds, 3),
            "duration_seconds": round(time.perf_counter() - started, 3),
            "transcribed_audio_seconds": round(audio_duration, 3),
            "real_time_factor": round(transcription_seconds / audio_duration, 4) if audio_duration else None,
            "max_rss_kib": usage.ru_maxrss,
        },
        "segment_count": len(segments),
        "segments": segments,
    }


def build_cues(asr_result: dict[str, Any], spans: list[SpeakerSpan] | None = None) -> list[Cue]:
    """Build readable ASR cues; speaker boundaries are optional input."""
    spans = spans or []
    words = []
    for segment in asr_result.get("segments", []):
        if not isinstance(segment, dict):
            continue
        for word in segment.get("words", []):
            if not isinstance(word, dict):
                continue
            text = str(word.get("text") or "")
            if not text.strip():
                continue
            start = float(word["start"])
            end = float(word["end"])
            if end <= start:
                continue
            words.append({"start": start, "end": end, "text": text, "speaker": _speaker_for(start, end, spans)})
    words.sort(key=lambda item: (item["start"], item["end"]))
    if not words:
        return []

    groups: list[dict[str, Any]] = []
    current: list[dict[str, Any]] = []
    current_speaker: str | None = None

    def flush() -> None:
        nonlocal current, current_speaker
        if current:
            groups.append({"speaker": current_speaker, "words": current})
        current = []
        current_speaker = None

    for word in words:
        speaker = word["speaker"]
        if current and speaker != current_speaker:
            flush()
        if not current:
            current_speaker = speaker
        elif (
            word["start"] - current[-1]["end"] >= _PAUSE_SPLIT_SECONDS
            and current[-1]["end"] - current[0]["start"] >= _TARGET_MIN_SECONDS
        ):
            flush()
            current_speaker = speaker
        current.append(word)
        duration = current[-1]["end"] - current[0]["start"]
        sentence_end = current[-1]["text"].rstrip().endswith((".", "?", "!"))
        if duration >= _HARD_MAX_SECONDS or duration >= _TARGET_MAX_SECONDS or (
            duration >= _TARGET_MIN_SECONDS and sentence_end
        ):
            flush()
    flush()

    # A short tail of the same speaker reads better joined to its preceding cue,
    # provided the result remains below the hard limit.
    merged: list[dict[str, Any]] = []
    for group in groups:
        group_duration = group["words"][-1]["end"] - group["words"][0]["start"]
        if merged and group["speaker"] == merged[-1]["speaker"] and group_duration < _TARGET_MIN_SECONDS:
            combined_duration = group["words"][-1]["end"] - merged[-1]["words"][0]["start"]
            if combined_duration <= _HARD_MAX_SECONDS:
                merged[-1]["words"].extend(group["words"])
                continue
        merged.append(group)

    cues = []
    for index, group in enumerate(merged, start=1):
        group_words = group["words"]
        text = "".join(str(word["text"]) for word in group_words).strip()
        if not text:
            continue
        cues.append(
            Cue(
                id=f"asr_cue_{index:04d}",
                start=round(float(group_words[0]["start"]), 3),
                end=round(float(group_words[-1]["end"]), 3),
                text=text,
            )
        )
    return cues


def render_vtt(cues: list[Cue]) -> str:
    lines = ["WEBVTT", ""]
    for cue in cues:
        lines.extend([cue.id, f"{_vtt_time(cue.start)} --> {_vtt_time(cue.end)}", cue.text, ""])
    return "\n".join(lines)


def _speaker_for(start: float, end: float, spans: list[SpeakerSpan]) -> str | None:
    overlaps: dict[str, float] = {}
    for span in spans:
        overlap = max(0.0, min(end, span.end) - max(start, span.start))
        if overlap:
            overlaps[span.speaker_id] = overlaps.get(span.speaker_id, 0.0) + overlap
    return max(overlaps.items(), key=lambda item: item[1])[0] if overlaps else None


def _vtt_time(seconds: float) -> str:
    milliseconds = max(0, round(seconds * 1000))
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    whole_seconds, millis = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{whole_seconds:02d}.{millis:03d}"
