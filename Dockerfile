FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production TZ=Asia/Kolkata PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
COPY package.json package-lock.json ./
# Only the small headless browser, to fit a free server.
RUN npm ci --omit=dev --no-audit --no-fund \
 && npx playwright install --with-deps --only-shell chromium \
 && apt-get install -y --no-install-recommends fonts-liberation tini \
 && rm -rf /var/lib/apt/lists/* /root/.npm
COPY src ./src
# tini cleans up finished browser processes.
ENTRYPOINT ["tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/cli.ts", "serve"]
