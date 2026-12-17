FROM node:24-alpine

WORKDIR /app

COPY package.json server.js set-password.js ./
COPY lib ./lib
COPY public ./public

RUN mkdir -p /data && chown -R node:node /app /data && chmod 700 /data

USER node

EXPOSE 8088

ENTRYPOINT []
CMD ["node", "server.js"]
