FROM node:22-alpine
WORKDIR /app
COPY server.mjs .
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_ENV=production
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
CMD ["node", "server.mjs"]
