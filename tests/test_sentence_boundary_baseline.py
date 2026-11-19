from err2text.sentence_boundary_review.runner import find_candidates, suggest_sentence_split


def test_find_candidates_uses_sentence_boundary_and_skips_system_notice() -> None:
    transcript = {
        "segments": [
            {"id": "seg_notice", "start": 0.0, "end": 2.0, "text": "Järgnevale saatele\nkuvatakse automaatsubtiitrid."},
            {"id": "seg_1", "start": 10.0, "end": 16.0, "text": "See on lause. Järgmine vastus", "speaker_id": "SPEAKER_00"},
        ]
    }
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 10.0, "end": 12.0},
        {"speaker_id": "SPEAKER_01", "start": 12.5, "end": 16.0},
    ]

    candidates = find_candidates(transcript, speakers)

    assert [item["segment_ids"] for item in candidates] == [["seg_1"]]
    assert candidates[0]["candidate_type"] == "SPEAKER_BOUNDARY"


def test_distinct_speakers_always_create_one_candidate_without_sentence_end() -> None:
    transcript = {"segments": [{"id": "seg_1", "start": 10.0, "end": 14.0, "text": "üks kaks kolm neli"}]}
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 10.5, "end": 11.5},
        {"speaker_id": "SPEAKER_01", "start": 11.5, "end": 14.0},
    ]

    candidates = find_candidates(transcript, speakers)

    assert len(candidates) == 1
    assert candidates[0]["candidate_type"] == "MULTI_SPEAKER_SEGMENT"


def test_repeated_same_speaker_intervals_do_not_create_candidate() -> None:
    transcript = {"segments": [{"id": "seg_1", "start": 10.0, "end": 14.0, "text": "üks kaks kolm neli"}]}
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 10.0, "end": 11.0},
        {"speaker_id": "SPEAKER_00", "start": 11.0, "end": 12.0},
        {"speaker_id": "SPEAKER_00", "start": 12.0, "end": 14.0},
    ]

    assert find_candidates(transcript, speakers) == []


def test_overlapping_distinct_speakers_get_overlap_candidate() -> None:
    transcript = {"segments": [{"id": "seg_1", "start": 10.0, "end": 14.0, "text": "üks kaks kolm neli"}]}
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 10.0, "end": 12.0},
        {"speaker_id": "SPEAKER_01", "start": 11.5, "end": 14.0},
    ]

    candidates = find_candidates(transcript, speakers)

    assert len(candidates) == 1
    assert candidates[0]["candidate_type"] == "OVERLAPPING_SPEECH"


def test_micro_secondary_label_is_diagnostic_only() -> None:
    transcript = {"segments": [{"id": "seg_1", "start": 10.0, "end": 14.0, "text": "üks kaks kolm neli"}]}
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 10.0, "end": 13.95},
        {"speaker_id": "SPEAKER_01", "start": 13.95, "end": 14.0},
    ]

    assert find_candidates(transcript, speakers) == []


def test_long_edge_only_secondary_without_text_boundary_is_attribution_conflict() -> None:
    transcript = {"segments": [{"id": "seg_1", "start": 10.0, "end": 14.0, "text": "üks kaks kolm neli"}]}
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 10.0, "end": 11.0},
        {"speaker_id": "SPEAKER_01", "start": 11.0, "end": 14.0},
    ]

    candidates = find_candidates(transcript, speakers)

    assert len(candidates) == 1
    assert candidates[0]["candidate_type"] == "SPEAKER_ATTRIBUTION_CONFLICT"


def test_short_edge_secondary_with_sentence_evidence_is_boundary_candidate() -> None:
    transcript = {"segments": [{"id": "seg_1", "start": 10.0, "end": 14.0, "text": "See on lause. Nii"}]}
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 10.0, "end": 13.6},
        {"speaker_id": "SPEAKER_01", "start": 13.6, "end": 14.0},
    ]

    candidates = find_candidates(transcript, speakers)

    assert len(candidates) == 1
    assert candidates[0]["candidate_type"] == "SPEAKER_BOUNDARY"


def test_new_vtt_dash_marks_supported_speaker_boundary_and_is_removed() -> None:
    text = "mitte kõigi-Ma kujutan ette"
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 10.0, "end": 12.0},
        {"speaker_id": "SPEAKER_01", "start": 12.0, "end": 14.0},
    ]
    transcript = {"segments": [{"id": "seg_1", "start": 10.0, "end": 14.0, "text": text}]}

    candidates = find_candidates(transcript, speakers)
    proposal = suggest_sentence_split(text, 10.0, 14.0, speakers)

    assert candidates[0]["candidate_type"] == "SPEAKER_BOUNDARY"
    assert proposal is not None
    assert proposal["text"] == "mitte kõigiMa kujutan ette"
    assert proposal["split_at"] == len("mitte kõigi")
    assert proposal["boundary_kind"] == "dash_speaker_marker"


def test_new_vtt_missing_dash_uses_case_change_with_pyannote_boundary() -> None:
    text = "või pomm võib tabada Ta annab kindlasti teistsuguse"
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 252.86, "end": 254.54},
        {"speaker_id": "SPEAKER_01", "start": 254.54, "end": 255.86},
    ]

    proposal = suggest_sentence_split(text, 252.86, 255.86, speakers)

    assert proposal is not None
    assert proposal["split_at"] == len("või pomm võib tabada")
    assert proposal["boundary_kind"] == "case_transition"


def test_punctuated_dash_marks_supported_speaker_boundary_and_keeps_period() -> None:
    text = "lähtub siis sellest eeldusest, et\nrahastamine tagatakse.-Kui tihti te"
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 638.06, "end": 640.1},
        {"speaker_id": "SPEAKER_01", "start": 640.488, "end": 642.34},
    ]

    proposal = suggest_sentence_split(text, 638.06, 642.34, speakers)

    assert proposal is not None
    assert proposal["boundary_kind"] == "punctuated_dash_speaker_marker"
    assert proposal["split_at"] == text.index("-")
    assert proposal["text"] == "lähtub siis sellest eeldusest, et\nrahastamine tagatakse.Kui tihti te"
    assert proposal["text"][:proposal["split_at"]].endswith("tagatakse.")
    assert proposal["text"][proposal["split_at"]:].startswith("Kui tihti te")


def test_repeated_dashes_mark_supported_speaker_boundary_and_are_all_removed() -> None:
    text = "miljonist--Reisirongide"
    speakers = [
        {"speaker_id": "SPEAKER_01", "start": 865.9, "end": 866.63},
        {"speaker_id": "SPEAKER_00", "start": 867.237, "end": 868.74},
    ]

    proposal = suggest_sentence_split(text, 865.9, 868.74, speakers)

    assert proposal is not None
    assert proposal["boundary_kind"] == "dash_speaker_marker"
    assert proposal["split_at"] == len("miljonist")
    assert proposal["text"] == "miljonistReisirongide"


def test_hyphenated_name_without_speaker_change_is_not_candidate() -> None:
    transcript = {"segments": [{"id": "seg_1", "start": 10.0, "end": 14.0, "text": "Põhja-Eesti haigla vastab"}]}
    speakers = [{"speaker_id": "SPEAKER_00", "start": 10.0, "end": 14.0}]

    assert find_candidates(transcript, speakers) == []


def test_dash_does_not_override_distant_pyannote_boundary() -> None:
    text = "Põhja-Eesti haigla annab siin pikema põhjaliku vastuse"
    speakers = [
        {"speaker_id": "SPEAKER_00", "start": 10.0, "end": 17.0},
        {"speaker_id": "SPEAKER_01", "start": 17.0, "end": 20.0},
    ]

    assert suggest_sentence_split(text, 10.0, 20.0, speakers) is None
