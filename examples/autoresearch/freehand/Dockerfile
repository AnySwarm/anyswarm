ARG PI_WORKER
FROM ${PI_WORKER}

RUN apt-get update \
  && apt-get install --no-install-recommends --yes build-essential cmake python3-venv \
  && rm -rf /var/lib/apt/lists/*

COPY freehand_ai-*.whl requirements.txt /tmp/freehand/
RUN python3 -m venv /opt/anyswarm/freehand \
  && /opt/anyswarm/freehand/bin/pip install --require-hashes -r /tmp/freehand/requirements.txt \
  && /opt/anyswarm/freehand/bin/pip install --no-deps /tmp/freehand/*.whl \
  && rm -rf /tmp/freehand
COPY --chown=0:0 --chmod=0555 adapter.mjs /opt/anyswarm/executors/freehand.mjs
COPY --chown=0:0 --chmod=0444 executor.json /opt/anyswarm/executors/freehand.json
RUN test "$(/opt/anyswarm/executors/freehand.mjs --version)" = "0.1.5"
LABEL org.anyswarm.opensandbox.freehand-version="0.1.5" \
      org.anyswarm.opensandbox.freehand-protocol="anyswarm-executor-v1" \
      org.anyswarm.freehand.source="https://github.com/microsoft/FreeHand/commit/50ffa8842478ff61982d1b2b543fe8486412566c"
