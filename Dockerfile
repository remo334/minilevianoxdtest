FROM node:20-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg fonts-dejavu-core ca-certificates curl git \
    && rm -rf /var/lib/apt/lists/* \
    && git config --global url."https://github.com/".insteadOf ssh://git@github.com/ \
    && git config --global --add url."https://github.com/".insteadOf git@github.com:

RUN mkdir -p /app/bin \
    && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
       -o /app/bin/yt-dlp_linux \
    && chmod +x /app/bin/yt-dlp_linux

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --legacy-peer-deps && npm cache clean --force

COPY . .

ENV NODE_ENV=production \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    FONT_PATH=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf \
    YTDLP_PATH=/app/bin/yt-dlp_linux

EXPOSE 8000

CMD ["node", "pair.js"]
