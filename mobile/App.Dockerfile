# Only OpenHack's locally compiled, unsigned runtimes belong in this context.
FROM openhack-mobile-builder:1
COPY --from=runtimes /compose.apk /compose.sha256 /compose.digest /java.apk /java.sha256 /java.digest /opt/app/
COPY --from=runtimes /compose.xml /java.xml /opt/app/
COPY app/build.py /opt/app/
ENTRYPOINT ["python3", "-I", "-B", "/opt/app/build.py"]
