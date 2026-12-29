FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /app
COPY package.json LICENSE ./
COPY src ./src
RUN mkdir /data && chown node:node /data && chmod 700 /data
WORKDIR /data
USER node
ENV GATE_LISTEN=0.0.0.0
EXPOSE 8787
CMD ["node", "/app/src/node.ts"]
