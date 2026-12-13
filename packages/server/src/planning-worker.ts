import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function start() {
  process.env.PLANNING_WORKER = 'true';
  const app = await NestFactory.createApplicationContext(AppModule);
  app.enableShutdownHooks();
}
start().catch(() => { console.error('Planning worker could not start'); process.exitCode = 1; });
