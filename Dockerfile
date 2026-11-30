# syntax=docker/dockerfile:1

# ---------- Stage 1: build the static Vite bundle ----------
FROM node:22-alpine AS build
WORKDIR /app

# Install deps first for better layer caching.
# `npm install` (not `npm ci`) so a lockfile written by a newer local npm
# can never break the container build.
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build

# ---------- Stage 2: serve with nginx on :3000 ----------
FROM nginx:1.27-alpine AS runtime

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/ >/dev/null 2>&1 || exit 1

CMD ["nginx", "-g", "daemon off;"]
