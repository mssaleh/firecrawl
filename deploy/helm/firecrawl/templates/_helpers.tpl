{{/* Common name/label helpers */}}
{{- define "firecrawl.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "firecrawl.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "firecrawl.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
app.kubernetes.io/name: {{ include "firecrawl.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
{{- end -}}

{{- define "firecrawl.selectorLabels" -}}
app.kubernetes.io/name: {{ include "firecrawl.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/* The Secret name to mount as env (existingSecret takes precedence). */}}
{{- define "firecrawl.secretName" -}}
{{- if .Values.existingSecret -}}{{ .Values.existingSecret }}{{- else -}}{{ include "firecrawl.fullname" . }}-secret{{- end -}}
{{- end -}}

{{/* Component fullname: <release>-firecrawl-<component> */}}
{{- define "firecrawl.componentName" -}}
{{- printf "%s-%s" (include "firecrawl.fullname" .root) .component | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/* firecrawl image ref */}}
{{- define "firecrawl.image" -}}
{{- printf "%s:%s" .Values.image.firecrawl.repository .Values.image.firecrawl.tag -}}
{{- end -}}

{{/* envFrom the shared ConfigMap + Secret (applied to every firecrawl process) */}}
{{- define "firecrawl.envFrom" -}}
- configMapRef:
    name: {{ include "firecrawl.fullname" . }}-config
- secretRef:
    name: {{ include "firecrawl.secretName" . }}
{{- end -}}

{{/* Service DNS of an in-chart component */}}
{{- define "firecrawl.svcHost" -}}
{{- printf "%s-%s.%s.svc" (include "firecrawl.fullname" .root) .component .root.Release.Namespace -}}
{{- end -}}
