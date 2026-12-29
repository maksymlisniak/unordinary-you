FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium ffmpeg fonts-noto-core fonts-noto-cjk python3-flask python3-gunicorn python3-pil \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --create-home renderer
WORKDIR /app
COPY containers/story-renderer/app.py containers/story-renderer/comic.py containers/story-renderer/common.py \
    containers/story-renderer/film.py containers/story-renderer/pdf.css containers/story-renderer/pdf.py \
    containers/story-renderer/storyboard.py /app/
COPY containers/story-renderer/fonts/ /app/fonts/
USER renderer
ENV PORT=8080 PYTHONUNBUFFERED=1
EXPOSE 8080
# Cloud Run sets PORT. Keep --workers equal to Cloud Run --concurrency (2) and
# --timeout at least 150s (Cloud Run request timeout is 180s).
CMD ["/bin/sh", "-c", "exec /usr/bin/python3 -m gunicorn.app.wsgiapp --bind 0.0.0.0:${PORT:-8080} --workers 2 --timeout 170 --graceful-timeout 30 app:app"]
