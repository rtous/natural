# RunPod serverless worker for natural (Ref2VA, or FL2VA with the MODE env var). Build from the REPO ROOT:
#   docker build --platform linux/amd64 -f runpod/Dockerfile -t <you>/natural-worker:v1 .
# Models are NOT in the image: they live on a network volume (see runpod/DEPLOY.md).

# CUDA 12.6 runs on more RunPod hosts than 13.x (which needs a very recent driver).
# Colab, where this was developed, used torch 2.14.1 + CUDA 13.0.
ARG BASE_IMAGE=pytorch/pytorch:2.14.1-cuda12.6-cudnn9-runtime
FROM ${BASE_IMAGE}

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    DIFFSYNTH_DOWNLOAD_SOURCE=huggingface

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates python3-venv \
    && rm -rf /var/lib/apt/lists/*

# The base image's Python is Ubuntu 24.04's system python3, where pip refuses to install
# ("externally-managed-environment", PEP 668) and can't upgrade apt's own packages. So packages go
# into a venv that still sees the image's torch (--system-site-packages): torch isn't reinstalled.
RUN python3 -m venv --system-site-packages /opt/venv
ENV PATH=/opt/venv/bin:$PATH

# DiffSynth-Studio pinned to the commit this repo was tested with (Colab, 2026-12-04).
# comfy-kitchen loads the int8/fp8 weights (PRECISION=int8|fp8); NF4 doesn't need it.
ARG DIFFSYNTH_COMMIT=59e064d
RUN git clone https://github.com/modelscope/DiffSynth-Studio.git /opt/DiffSynth-Studio \
    && git -C /opt/DiffSynth-Studio checkout ${DIFFSYNTH_COMMIT}
RUN pip install -e /opt/DiffSynth-Studio bitsandbytes comfy-kitchen av runpod huggingface_hub gdown
# Fail the build if pip replaced the image's torch (another CUDA build may not run on RunPod's hosts).
RUN python -c "import torch, diffsynth, bitsandbytes, av, runpod; print('torch', torch.__version__); assert torch.__version__.startswith('2.14.1'), torch.__version__"

WORKDIR /app
COPY infer.py download_models.py /app/
COPY runpod/handler.py /app/runpod/handler.py

CMD ["python", "-u", "/app/runpod/handler.py"]
