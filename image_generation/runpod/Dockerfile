# RunPod serverless worker for image generation (Wan 2.2 T2V-A14B, low-noise expert). Build with
# image_generation/ as the build context:
#   docker build --platform linux/amd64 -f runpod/Dockerfile -t <you>/natural-image-worker:v1 .   (from image_generation/)
# Models are NOT in the image: they live on a network volume (see runpod/DEPLOY.md).

# Same base as the video worker: CUDA 12.6 runs on more RunPod hosts than 13.x.
ARG BASE_IMAGE=pytorch/pytorch:2.14.1-cuda12.6-cudnn9-runtime
FROM ${BASE_IMAGE}

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HUB_OFFLINE=1

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3-venv \
    && rm -rf /var/lib/apt/lists/*

# Ubuntu's system python refuses pip installs (PEP 668): a venv that still sees the image's torch.
RUN python3 -m venv --system-site-packages /opt/venv
ENV PATH=/opt/venv/bin:$PATH

# The versions tested in Colab (2026-12-16). bitsandbytes is only for GPU_TYPE=t4 (4-bit text encoder).
RUN pip install diffusers==0.43.0 transformers==5.24.1 accelerate==1.16.0 peft==0.22.0 gguf==0.19.0 \
    sentencepiece==0.2.3 protobuf ftfy runpod huggingface_hub
# Fail the build if pip replaced the image's torch (another CUDA build may not run on RunPod's hosts).
RUN python -c "import torch, diffusers, transformers, peft, gguf, runpod; print('torch', torch.__version__); assert torch.__version__.startswith('2.14.1'), torch.__version__"

WORKDIR /app
COPY infer.py download_models.py /app/
COPY runpod/handler.py /app/runpod/handler.py
# With the repo root as build context the COPYs above silently take the video worker's files of the
# same names: fail the build instead.
RUN grep -q "Wan 2.2" /app/infer.py || { echo "Wrong build context: set it to image_generation, not the repo root"; exit 1; }

CMD ["python", "-u", "/app/runpod/handler.py"]
