FROM python:3.12-slim

ARG UGLYERR_REF
ARG TORCH_VERSION=2.11.0
ARG PYANNOTE_VERSION=4.0.7
ARG YTDLP_VERSION
ARG FASTER_WHISPER_VERSION
ARG PYAV_VERSION
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY pyproject.toml README.md process.py ./
RUN test -n "$UGLYERR_REF" \
    && test -n "$YTDLP_VERSION" \
    && test -n "$FASTER_WHISPER_VERSION" \
    && test -n "$PYAV_VERSION" \
    && pip install --no-cache-dir \
        --index-url https://download.pytorch.org/whl/cpu \
        --extra-index-url https://pypi.org/simple \
        "torch==${TORCH_VERSION}+cpu" \
        "torchaudio==${TORCH_VERSION}+cpu" \
        "torchcodec==0.13.0+cpu" \
        "yt-dlp==${YTDLP_VERSION}" \
        "pyannote.audio==${PYANNOTE_VERSION}" \
    && pip install --no-cache-dir \
        "av==${PYAV_VERSION}" \
        "faster-whisper==${FASTER_WHISPER_VERSION}" \
    && pip install --no-cache-dir "git+https://github.com/smarbaa/yt-dlp-ugly-err.git@${UGLYERR_REF}"
COPY src ./src
COPY backend ./backend
RUN pip install --no-cache-dir --no-deps .
RUN pip install --no-cache-dir "oracledb>=2.5" "python-dotenv>=1.0"

ENV PYTHONUNBUFFERED=1
ENV PYTHONPATH=/app/backend:/app/src
ENTRYPOINT ["python", "process.py"]
