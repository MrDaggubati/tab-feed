FROM python:3.15-slim

# Apply available distribution package updates.
RUN apt-get update \
 && apt-get upgrade -y \
 && rm -rf /var/lib/apt/lists/*

# Non-root user; /data is where the feed state lives (mount a volume here)
RUN useradd --system --uid 10001 --no-create-home tabfeed \
 && mkdir /data && chown tabfeed /data

WORKDIR /app
COPY server/tabfeed.py server/queue.css server/queue.js ./
COPY extension/icons/tabfeed.svg ./tabfeed.svg

USER tabfeed
VOLUME /data
EXPOSE 8787

# Token comes from the TABFEED_TOKEN environment variable (required: the server
# refuses to listen on 0.0.0.0 without one)
CMD ["python", "tabfeed.py", "--host", "0.0.0.0", "--port", "8787", "--state", "/data/tabfeed-state.json"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8787/', timeout=2)"
