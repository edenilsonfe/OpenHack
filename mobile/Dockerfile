# Build with explicit local named contexts as documented in mobile/README.md.
FROM eclipse-temurin:21-jdk-jammy AS base
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
ENV HOME=/tmp LANG=C.UTF-8 ANDROID_USER_HOME=/tmp/android JAVA_TOOL_OPTIONS="-Duser.home=/tmp -Djava.io.tmpdir=/tmp -Djava.awt.headless=true -XX:ActiveProcessorCount=2 -Xmx1500m"
COPY worker.py /opt/adapter/worker.py
WORKDIR /tmp
USER 65534:65534
ENTRYPOINT ["python3", "-I", "-B", "/opt/adapter/worker.py"]

FROM base AS sdk
# The analyzer JARs are portable. AAPT itself must be a Linux executable.
COPY --from=androidtools /lib/ /opt/android/cmdline-tools/latest/lib/
COPY --from=androidtools /source.properties /opt/android/cmdline-tools/latest/
COPY --from=buildtools /lib/apksigner.jar /opt/android/build-tools/current/lib/
COPY --from=buildtools /source.properties /opt/android/build-tools/current/
COPY --from=buildtools /lib64/libc++.so* /opt/android/build-tools/current/lib64/
COPY --chmod=0755 --from=buildtools /aapt /aapt2 /opt/android/build-tools/current/
ENV ANDROID_SDK_ROOT=/opt/android

FROM base AS builder
COPY --from=platform /android.jar /opt/builder/
COPY --from=buildtools /lib/apksigner.jar /lib/d8.jar /opt/builder/
COPY --from=buildtools /lib64/libc++.so* /opt/lib64/
COPY --from=buildtools --chmod=0755 /aapt2 /zipalign /opt/builder/
COPY rebuild/MainActivity.java rebuild/AndroidManifest.xml rebuild/build.py /opt/builder/
ENTRYPOINT ["python3", "-I", "-B", "/opt/builder/build.py"]

FROM base AS headless
COPY --from=ghidra / /opt/ghidra/
COPY --chmod=0755 --from=ghidra /support/analyzeHeadless /support/launch.sh /opt/ghidra/support/
COPY MobileInventory.java MobileFunctionScope.java /opt/adapter/
