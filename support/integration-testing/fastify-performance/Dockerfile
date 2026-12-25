ARG BASE_IMAGE
FROM ${BASE_IMAGE}
ARG CAPTURE_UID
ARG CAPTURE_GID
COPY --chown=${CAPTURE_UID}:${CAPTURE_GID} snapshot/ /opt/redbox-portal/
WORKDIR /opt/redbox-portal
ENV NODE_ENV=production NODE_OPTIONS=--max-old-space-size=1024
ENTRYPOINT ["node", "support/integration-testing/fastify-performance/owner.cjs"]
