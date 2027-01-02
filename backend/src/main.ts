import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { BigIntSerializerInterceptor } from './common/bigint.interceptor';
import { sessionCookieMiddleware } from './common/session.middleware';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Avatar images are sent as base64 data URLs in JSON bodies, so raise the
  // body-parser limit above Express's default 100kb.
  app.useBodyParser('json', { limit: '10mb' });
  app.useBodyParser('urlencoded', { limit: '10mb', extended: true });
  app.setGlobalPrefix('api/v1');
  app.enableCors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173', credentials: true });
  app.enableShutdownHooks();
  app.use(sessionCookieMiddleware);
  app.useGlobalInterceptors(new BigIntSerializerInterceptor());
  const port = Number(process.env.API_PORT || 8787);
  console.log('Starting HTTP listener on port ' + port + '...');
  await app.listen(port);
  console.log('NestJS API listening on http://localhost:' + port);
}

void bootstrap().catch((error: unknown) => {
  console.error('NestJS API failed to start:', error);
  process.exitCode = 1;
});
