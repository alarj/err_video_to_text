from __future__ import annotations


ASR_TRANSCRIPTION_NOTICE_VTT = (
    "Saate transkriptsioon on loodud AI abil\n"
    "TalTechNLP kõnetuvastusmudeliga saate heliribast.\n"
    "Transkriptsiooni ei ole toimetatud."
)
ASR_TRANSCRIPTION_NOTICE = " ".join(ASR_TRANSCRIPTION_NOTICE_VTT.split())

SYSTEM_NOTICES = frozenset(
    {
        "Järgnevale saatele kuvatakse automaatsubtiitrid.",
        "Teksti automaatsel tuvastamisel võib esineda ebatäpsusi.",
        ASR_TRANSCRIPTION_NOTICE,
    }
)


def normalize_notice_text(value: object) -> str:
    return " ".join(str(value or "").split())


def is_system_notice(value: object) -> bool:
    return normalize_notice_text(value) in SYSTEM_NOTICES
