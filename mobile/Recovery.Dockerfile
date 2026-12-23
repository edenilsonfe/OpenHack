# All named contexts contain trusted, preinstalled tools only.
FROM openhack-mobile-sdk:2
ENV DOTNET_ROOT=/opt/dotnet DOTNET_EnableDiagnostics=0 DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1
COPY --from=runtime / /opt/dotnet/
COPY --chmod=0755 --from=runtime /dotnet /opt/dotnet/dotnet
COPY --from=managed / /opt/managed/
COPY --from=elflibs /elftools/ /opt/adapter/elftools/
COPY --from=jadx /*-all.jar /opt/tools/jadx.jar
COPY recovery/*.java /opt/adapter/
USER root
RUN mkdir -p /opt/reader && javac -encoding UTF-8 -proc:none -classpath /opt/tools/jadx.jar -d /opt/reader /opt/adapter/*.java
USER 65534:65534
COPY worker.py recover.py /opt/adapter/
COPY recovery/*.py /opt/adapter/recovery/
ENTRYPOINT ["python3", "-I", "-B", "/opt/adapter/recover.py"]
