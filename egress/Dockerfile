# Egress proxy: the sandbox's only way out when a built agent runs. Standard library only.
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY proxy.py /app/proxy.py
COPY allowlist /etc/egress/allowlist
USER 65534:65534
EXPOSE 8888
CMD ["python", "-I", "/app/proxy.py"]
