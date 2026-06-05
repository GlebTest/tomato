# --- ЭТАП 1: Сборка (Build Stage) ---
FROM node:18-alpine AS builder
WORKDIR /app

# Копируем файлы зависимостей
COPY package*.json ./

# Устанавливаем ВСЕ зависимости (включая devDependencies, если появятся)
RUN npm ci

# Копируем исходный код
COPY server.js ./


# --- ЭТАП 2: Финальный продакшн-образ (Production Stage) ---
FROM node:18-alpine AS runner
WORKDIR /app

# Устанавливаем переменную окружения для продакшна
ENV NODE_ENV=production

# Копируем из первого этапа только то, что нужно для работы
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/server.js ./

# Открываем порт 3000
EXPOSE 3000

# Переключаемся на безопасного пользователя "node" (встроен в alpine-образ), вместо root
USER node

# Добавляем HEALTHCHECK (тервейсконтрол), чтобы Coolify знал, жив ли контейнер
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/api/boiler/status', (res) => res.statusCode === 200 ? process.exit(0) : process.exit(1))"

# Команда для запуска
CMD ["npm", "start"]