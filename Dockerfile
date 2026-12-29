FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS data
RUN mkdir /data && chown node:node /data && chmod 700 /data

# Only copies here, so every platform builds without emulation.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /app
COPY package.json LICENSE ./
COPY src ./src
COPY --from=data --chown=node:node --chmod=700 /data /data
WORKDIR /data
USER node
ENV GATE_LISTEN=0.0.0.0
EXPOSE 8787
CMD ["node", "/app/src/node.ts"]
