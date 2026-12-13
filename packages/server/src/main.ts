import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const jwtSecret = process.env.JWT_SECRET;
  if (
    !jwtSecret
    || jwtSecret.length < 32
    || jwtSecret === 'dev-secret'
    || jwtSecret === 'change-me-to-a-random-string'
    || jwtSecret.startsWith('replace-')
  ) {
    console.error('[FATAL] JWT_SECRET 未设置或使用了不安全的默认值，拒绝启动。');
    process.exit(1);
  }

  const app = await NestFactory.create(AppModule);
  // In Compose only the edge can reach the production API. It appends the
  // client IP to X-Forwarded-For. Never use the untrusted leftmost entry.
  if (process.env.NODE_ENV === 'production') app.getHttpAdapter().getInstance().set('trust proxy', 1);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }));
  const corsOrigins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  // Native WeChat mini-program requests do not use browser CORS. Keep the API
  // closed to arbitrary web origins unless an explicit operations allow-list
  // is configured for a browser-based diagnostic client.
  app.enableCors({
    origin: corsOrigins.length ? corsOrigins : false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID', 'X-CalmRoute'],
    credentials: corsOrigins.length > 0,
  });
  app.enableShutdownHooks();
  const port = process.env.PORT || 3000;
  await app.listen(port);
  console.log(`Server listening on port ${port}`);
}
bootstrap();
