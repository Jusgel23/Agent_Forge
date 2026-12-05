FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PYDANTIC_AI_NO_BANNER=1

# Libraries generated agents typically import. The sandbox has no internet, so it
# cannot pip install anything at check time.
COPY requirements.txt /app/requirements.txt
RUN pip install -r /app/requirements.txt

COPY server.py check.py trace_run.py /app/

USER 65534:65534
EXPOSE 8080
CMD ["python", "-I", "/app/server.py"]
