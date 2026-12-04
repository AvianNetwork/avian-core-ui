# Dashboard for an Avian Core node: plain Node.js, no npm packages.
FROM node:22-alpine
LABEL org.opencontainers.image.title="Avian Core dashboard" \
      org.opencontainers.image.source="https://github.com/AvianNetwork/avian-core-ui" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app
COPY server.js geo.js ./
COPY geo ./geo
COPY public ./public

ENV NODE_ENV=production PORT=3000
USER node
EXPOSE 3000
CMD ["node", "server.js"]
