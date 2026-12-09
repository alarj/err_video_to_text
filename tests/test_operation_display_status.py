from app.api.routes import _display_background_operation


def operation(operation_id: int, operation_type: str, outcome: str | None) -> tuple:
    return (operation_id, 165, operation_type, 1, 100 + operation_id, outcome, None)


def test_running_asr_is_displayed_before_queued_dependent_diarization() -> None:
    asr = operation(39, "asr", None)
    diarization = operation(40, "diarization", None)

    assert _display_background_operation([asr, diarization]) == asr


def test_diarization_is_displayed_after_asr_succeeds() -> None:
    asr = operation(39, "asr", "SUCCEEDED")
    diarization = operation(40, "diarization", None)

    assert _display_background_operation([asr, diarization]) == diarization


def test_failed_predecessor_remains_the_displayed_blocker() -> None:
    asr = operation(39, "asr", "FAILED")
    diarization = operation(40, "diarization", None)

    assert _display_background_operation([asr, diarization]) == asr


def test_final_operation_is_displayed_after_whole_chain_succeeds() -> None:
    asr = operation(39, "asr", "SUCCEEDED")
    diarization = operation(40, "diarization", "SUCCEEDED")

    assert _display_background_operation([asr, diarization]) == diarization
