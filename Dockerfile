FROM node:20-slim

# Prisma's query engine needs OpenSSL at runtime.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma
RUN npm ci

COPY . .
RUN npm run build

# Business hours are evaluated in the server's local time.
ENV TZ=America/Bogota

CMD ["npm", "run", "start:prod"]
