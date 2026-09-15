FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production

COPY package*.json ./
RUN npm install

COPY prisma ./prisma
RUN npx prisma generate

COPY . .

EXPOSE 3001

# Database changes are applied by the platform Publish flow; never run DDL at
# container startup.
CMD ["npx", "tsx", "src/index.ts"]
