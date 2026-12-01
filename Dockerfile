FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY public ./public
COPY server ./server
ENV PORT=3000
EXPOSE 3000
USER node
CMD ["node", "server/server.js"]
