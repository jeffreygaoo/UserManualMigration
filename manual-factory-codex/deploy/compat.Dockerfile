ARG BASE_IMAGE=manual-manager:0.6.22
FROM ${BASE_IMAGE}
ENV MF_COMPAT_READONLY=1 MF_ENABLE_MATERIALS=0
LABEL manual-manager.compat="readonly-navigation-v1"
