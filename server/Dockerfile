# syntax=docker/dockerfile:1

FROM node:22-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production

# Match numeric UID/GID across Express API, BullMQ worker, and FastAPI for shared UPLOAD_DIR volume access
RUN addgroup -g 10001 -S docuwise \
    && adduser -u 10001 -S -G docuwise docuwise \
    && mkdir -p /app/uploads /app/logs \
    && chown -R docuwise:docuwise /app

COPY --from=deps --chown=docuwise:docuwise /app/node_modules ./node_modules
COPY --chown=docuwise:docuwise package.json ./
COPY --chown=docuwise:docuwise src ./src

USER docuwise

EXPOSE 5000

CMD ["node", "src/server.js"]
