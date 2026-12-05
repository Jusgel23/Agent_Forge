FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PYDANTIC_AI_NO_BANNER=1

WORKDIR /srv

COPY requirements.txt .
RUN pip install -r requirements.txt

# Bake the docs-search embedding model (~130 MB) into the image, so the container never
# downloads anything at runtime.
RUN python -c "from fastembed import TextEmbedding; TextEmbedding('nomic-ai/nomic-embed-text-v1.5-Q', cache_dir='/models')"
ENV HF_HUB_OFFLINE=1

COPY app ./app

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
