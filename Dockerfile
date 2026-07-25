# ---- build stage: compile TypeScript ----
FROM node:20-alpine AS build
WORKDIR /app

# Install all deps (including dev) for the build.
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- runtime stage: prod deps + compiled output only ----
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
# Ship the sample dialplan alongside the image for ops convenience.
COPY dialplan ./dialplan

# Run as the non-root user that the node image provides.
USER node

EXPOSE 3000
CMD ["node", "dist/index.js"]
