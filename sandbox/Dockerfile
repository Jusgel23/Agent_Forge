FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PYDANTIC_AI_NO_BANNER=1

# Libraries generated agents typically import. The sandbox has no internet, so it
# cannot pip install anything at check time.
COPY requirements.txt /app/requirements.txt
RUN pip install -r /app/requirements.txt

# The embedding model for forge_docs (big-document search), baked in: runs never download anything.
RUN python -c "from fastembed import TextEmbedding; TextEmbedding('nomic-ai/nomic-embed-text-v1.5-Q', cache_dir='/models')" \
    && chmod -R a+rX /models
ENV HF_HUB_OFFLINE=1 \
    FASTEMBED_CACHE=/models

# forge_docs is importable by generated agents (isolated mode still sees site-packages).
COPY forge_docs.py /usr/local/lib/python3.12/site-packages/forge_docs.py
COPY server.py check.py trace_run.py /app/

USER 65534:65534
EXPOSE 8080
CMD ["python", "-I", "/app/server.py"]
