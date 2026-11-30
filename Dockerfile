FROM node:24-alpine
WORKDIR /app
COPY package.json server.mjs db.mjs lib.mjs ./
COPY public ./public
ENV PORT=3000 DB_PATH=/app/data/bookings.sqlite
EXPOSE 3000
CMD ["node", "server.mjs"]
