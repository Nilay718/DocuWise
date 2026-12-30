# syntax=docker/dockerfile:1

FROM python:3.12-slim AS builder
WORKDIR /build

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt ./
RUN pip install --no-cache-dir --upgrade pip setuptools wheel \
    && pip install --no-cache-dir -r requirements.txt

FROM python:3.12-slim AS runtime
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:$PATH" \
    TESSDATA_PREFIX="/app/tessdata" \
    FASTEMBED_CACHE_PATH="/app/.cache/fastembed" \
    HF_HOME="/app/.cache/huggingface"

# Install runtime OS libraries for Tesseract OCR (English + Hindi) and PyMuPDF
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        tesseract-ocr \
        tesseract-ocr-eng \
        tesseract-ocr-hin \
        libglib2.0-0 \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Match UID/GID 10001 with Express API & Worker so shared /app/uploads volume works seamlessly
RUN groupadd -g 10001 docuwise \
    && useradd -u 10001 -g docuwise -m -d /app docuwise \
    && mkdir -p /app/uploads /app/.cache/fastembed /app/.cache/huggingface /app/logs \
    && chown -R docuwise:docuwise /app

COPY --from=builder --chown=docuwise:docuwise /opt/venv /opt/venv
COPY --chown=docuwise:docuwise . .

USER docuwise

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
