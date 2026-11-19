from err2text.asr import build_cues, render_vtt
from err2text.models import SpeakerSpan


def _result(words: list[dict[str, object]]) -> dict[str, object]:
    return {"segments": [{"words": words}]}


def test_cues_never_cross_detected_speaker_boundary() -> None:
    result = _result([
        {"start": 0.0, "end": 1.0, "text": " Tere"},
        {"start": 1.0, "end": 2.0, "text": " õhtust."},
        {"start": 2.0, "end": 3.0, "text": " Tere"},
        {"start": 3.0, "end": 4.0, "text": " teile."},
    ])
    spans = [
        SpeakerSpan("SPEAKER_00", 0.0, 2.0),
        SpeakerSpan("SPEAKER_01", 2.0, 4.0),
    ]

    cues = build_cues(result, spans)

    assert [(cue.start, cue.end, cue.text) for cue in cues] == [
        (0.0, 2.0, "Tere õhtust."),
        (2.0, 4.0, "Tere teile."),
    ]


def test_same_speaker_cues_are_readable_and_bounded() -> None:
    words = [
        {"start": float(index), "end": float(index + 1), "text": f" sõna{index}"}
        for index in range(12)
    ]
    spans = [SpeakerSpan("SPEAKER_00", 0.0, 12.0)]

    cues = build_cues(_result(words), spans)

    assert len(cues) == 2
    assert cues[0].end - cues[0].start == 7.0
    assert cues[1].end - cues[1].start == 5.0
    assert all(cue.end - cue.start <= 10.0 for cue in cues)


def test_sentence_end_is_preferred_after_four_seconds() -> None:
    words = [
        {"start": 0.0, "end": 1.0, "text": " See"},
        {"start": 1.0, "end": 2.0, "text": " on"},
        {"start": 2.0, "end": 3.0, "text": " esimene"},
        {"start": 3.0, "end": 4.0, "text": " lause."},
        {"start": 4.0, "end": 5.0, "text": " Järgmine"},
        {"start": 5.0, "end": 6.0, "text": " loomulik"},
        {"start": 6.0, "end": 7.0, "text": " tekst"},
        {"start": 7.0, "end": 8.0, "text": " jätkub"},
        {"start": 8.0, "end": 9.0, "text": " siin."},
    ]
    spans = [SpeakerSpan("SPEAKER_00", 0.0, 9.0)]

    cues = build_cues(_result(words), spans)

    assert [cue.text for cue in cues] == [
        "See on esimene lause.",
        "Järgmine loomulik tekst jätkub siin.",
    ]


def test_generated_vtt_uses_asr_cue_ids_and_timestamps() -> None:
    vtt = render_vtt(build_cues(
        _result([{"start": 1.25, "end": 2.5, "text": " Tere."}]),
        [SpeakerSpan("SPEAKER_00", 1.0, 3.0)],
    ))

    assert "asr_cue_0001" in vtt
    assert "00:00:01.250 --> 00:00:02.500" in vtt
    assert "Tere." in vtt
