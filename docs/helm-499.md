# Machaira Deployment comparison for #499

This local render uses Helm 4.3.1, the pinned image, bundled speech providers
and chart defaults for everything else. The updated template produces the same
Deployment below with the v0.19.4 chart defaults, which lack both speech
liveness probe maps. In that case each probe falls back to a failure threshold
of 6 and a timeout of 10 seconds.

```sh
helm template machaira deploy/helm/machaira \
  -f deploy/helm/values-live.yaml \
  --set inference.stt.mode=bundled,inference.tts.mode=bundled \
  --show-only templates/deployment.yaml
```

For the live comparison, Talos should supply the release's own values first,
then `-f deploy/helm/values-live.yaml`, keeping the release's provider settings
in place of the local `--set` flags. Check the complete pod template against
the running Deployment. Revision 7's stored manifest already differs from live.
A change to the pod template triggers a restart under `Recreate`.

<details>
<summary>Local helm template output</summary>

```yaml
---
# Source: machaira/templates/deployment.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: machaira
  labels:
    helm.sh/chart: machaira-0.23.0
    app.kubernetes.io/name: machaira
    app.kubernetes.io/instance: machaira
    app.kubernetes.io/version: "0.23.0"
    app.kubernetes.io/managed-by: Helm
spec:
  replicas: 1
  strategy:
    type: Recreate
  selector:
    matchLabels:
      app.kubernetes.io/name: machaira
      app.kubernetes.io/instance: machaira
  template:
    metadata:
      labels:
        app.kubernetes.io/name: machaira
        app.kubernetes.io/instance: machaira
    spec:
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        runAsGroup: 1000
        fsGroup: 1000
        fsGroupChangePolicy: OnRootMismatch
      initContainers:
        - name: inference-cache-init
          image: busybox:1.37.0
          imagePullPolicy: IfNotPresent
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
            readOnlyRootFilesystem: true
          command:
            - /bin/sh
            - -ec
            - >-
              mkdir -p
              /data/stt-model-cache
          volumeMounts:
            - name: data
              mountPath: /data
      # Optional inference providers must not gate pod readiness: CPU-bound synthesis
      # can stall their health checks and remove every application Service endpoint.
      # Machaira reports provider readiness itself. Keep startup checks and lenient
      # liveness probes so a busy provider does not restart during normal inference.
      containers:
        - name: machaira
          image: "ghcr.io/gobha-me/machaira:0.23.0@sha256:6d66583afc7b35329af55a9893b2cdd4490db77ff05652c5808e29679ad2df4d"
          imagePullPolicy: IfNotPresent
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
            readOnlyRootFilesystem: true
          ports:
            - name: http
              containerPort: 5274
              protocol: TCP
          env:
            - name: NODE_ENV
              value: production
            - name: HOST
              value: 0.0.0.0
            - name: PORT
              value: "5274"
            - name: MACHAIRA_DB_PATH
              value: /app/server/data/machaira.sqlite
            - name: MACHAIRA_DEPLOYMENT_PROVIDERS_JSON
              value: "{\"stt\":{\"baseUrl\":\"http://127.0.0.1:8000/v1\",\"engine\":\"speaches\",\"model\":\"Systran/faster-whisper-small\",\"source\":\"bundled\"},\"tts\":{\"baseUrl\":\"http://127.0.0.1:8880/v1\",\"engine\":\"kokoro\",\"model\":\"kokoro\",\"source\":\"bundled\",\"voice\":\"af_heart\"}}"
            - name: MACHAIRA_SECRET_KEY
              valueFrom:
                secretKeyRef:
                  name: machaira
                  key: MACHAIRA_SECRET_KEY
          livenessProbe:
            httpGet:
              path: /api/health
              port: http
            initialDelaySeconds: 15
            periodSeconds: 30
            timeoutSeconds: 5
            failureThreshold: 3
          readinessProbe:
            httpGet:
              path: /api/health
              port: http
            initialDelaySeconds: 3
            periodSeconds: 10
            timeoutSeconds: 3
            failureThreshold: 3
          resources:
            limits:
              cpu: "1"
              memory: 1Gi
            requests:
              cpu: 100m
              memory: 256Mi
          volumeMounts:
            - name: data
              mountPath: /app/server/data
            - name: tmp
              mountPath: /tmp
        - name: tts
          image: "ghcr.io/remsky/kokoro-fastapi-cpu:v0.8.0"
          imagePullPolicy: IfNotPresent
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
          ports:
            - name: tts
              containerPort: 8880
              protocol: TCP
          env:
            - name: API_LOG_LEVEL
              value: WARNING
            - name: ENABLE_DEBUG_ENDPOINTS
              value: "false"
            - name: ALLOW_DEV_UNLOAD
              value: "false"
          startupProbe:
            httpGet:
              path: /health
              port: tts
            periodSeconds: 5
            timeoutSeconds: 3
            failureThreshold: 120
          livenessProbe:
            httpGet:
              path: /health
              port: tts
            periodSeconds: 30
            timeoutSeconds: 10
            failureThreshold: 6
          resources:
            limits:
              cpu: "2"
              memory: 4Gi
            requests:
              cpu: 500m
              memory: 1Gi
          volumeMounts:
            - name: tmp
              mountPath: /tmp
        - name: stt
          image: "ghcr.io/speaches-ai/speaches:0.8.3-cpu"
          imagePullPolicy: IfNotPresent
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
            readOnlyRootFilesystem: true
          ports:
            - name: stt
              containerPort: 8000
              protocol: TCP
          env:
            - name: ENABLE_UI
              value: "false"
            - name: LOG_LEVEL
              value: warning
            - name: WHISPER__INFERENCE_DEVICE
              value: cpu
            - name: WHISPER__COMPUTE_TYPE
              value: int8
            - name: WHISPER__TTL
              value: "-1"
            - name: STT_MODEL
              value: "Systran/faster-whisper-small"
          lifecycle:
            postStart:
              exec:
                command:
                  - /bin/sh
                  - -ec
                  - >-
                    until curl --fail --silent http://127.0.0.1:8000/health >/dev/null; do sleep 2; done;
                    curl --fail --silent --request POST
                    "http://127.0.0.1:8000/v1/models/${STT_MODEL}" >/dev/null
          startupProbe:
            httpGet:
              path: /health
              port: stt
            periodSeconds: 5
            timeoutSeconds: 3
            failureThreshold: 120
          livenessProbe:
            httpGet:
              path: /health
              port: stt
            periodSeconds: 30
            timeoutSeconds: 10
            failureThreshold: 6
          resources:
            limits:
              cpu: "2"
              memory: 4Gi
            requests:
              cpu: "1"
              memory: 2Gi
          volumeMounts:
            - name: data
              mountPath: /home/ubuntu/.cache/huggingface
              subPath: stt-model-cache
            - name: tmp
              mountPath: /tmp
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: machaira
        - name: tmp
          emptyDir: {}


```

</details>
