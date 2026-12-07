# Changelog

## 0.23.0

- #344 — Show the translation code on phones and name the picker controls with code and full name
- #347 — Skip or split oversize embedding inputs instead of failing the rebuild (closes #346, fixes #348)
- Schema migrates 14 → 16, forward-only, no down path
- Rollback: restore the pre-roll backup, then the 0.22.0 image `ghcr.io/gobha-me/machaira:0.22.0@sha256:d4870251713e43677033cfd9edc191bbfa1aa22d758215435a5591361b925c8e`
