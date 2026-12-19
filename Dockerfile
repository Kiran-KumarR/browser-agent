# Official Playwright image with Chromium + OS dependencies preinstalled
FROM mcr.microsoft.com/playwright:v1.52.0-noble

WORKDIR /app

# Enable Corepack so Yarn 4 (declared in package.json#packageManager) is used automatically
RUN corepack enable

COPY package.json yarn.lock .yarnrc.yml ./
RUN yarn install --immutable

COPY src ./src
COPY client ./client
COPY public ./public

RUN yarn build:ui
RUN mkdir -p /app/data /app/uploads

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV HEADLESS=true

EXPOSE 3000

CMD ["yarn", "start"]
