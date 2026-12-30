import 'reflect-metadata';
import { AccountController, AccountLinksController } from './account.js';
import { readFile } from 'node:fs/promises';
import type { KeyObject } from 'node:crypto';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import express from 'express';
import type { Request, Response } from 'express';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { CLIENT_IP_HEADER, asAuthenticationAttempt, createAuth, type Auth } from '@osp/auth';
import { assertRuntimeRole, createClient, isBusy, MARKER_KEY, restoreGuard, type PrismaClient } from '@osp/database';
import { Redis } from 'ioredis';
import { loadCredentialPublicKey } from '@osp/shared/credential-envelope';
import { createClientIpResolver } from './client-ip.js';
import type { ApiConfig } from './config.js';
import {
  HealthController,
  InvitationAcceptController,
  MeController,
  SetupController,
  WorkspacesController,
} from './controllers.js';
import { OwnershipController } from './ownership.js';
import { DeletionController } from './deletion-controller.js';
import { ReadOnlyWhileDeleting } from './deletion.js';
import { ENDPOINTS, parseEndpoints, type Endpoints } from './ai-destinations.js';
import { AiTaskService } from './ai-task-service.js';
import { AiTasksController } from './ai-tasks.js';
import { AiSettingsController, ProvidersController } from './providers.js';
import { CREDENTIAL_KEY, ProvidersService } from './provider-service.js';
import { AgentsService } from './agent-service.js';
import { AgentsController } from './agents.js';
import { SignalsService } from './signal-service.js';
import { SourceRegistryService } from './source-registry.js';
import { SignalsController } from './signals.js';
import { SuppressionsService } from './suppression-service.js';
import { ContactsService } from './contact-service.js';
import { EligibilityService } from './eligibility-service.js';
import { EligibilityController } from './eligibility.js';
import { EnrichmentService } from './enrichment-service.js';
import { EnrichmentController } from './enrichment.js';
import { PreviewsService } from './preview-service.js';
import { QualificationService } from './qualification-service.js';
import { QualificationController } from './qualification.js';
import { mountRunnerRoutes } from './runner-routes.js';
import { RunnerService } from './runner-service.js';
import { RunnersController } from './runners.js';
import { OutreachController } from './outreach.js';
import { OutreachService } from './outreach-service.js';
import { InboxController } from './inbox.js';
import { InboxService } from './inbox-service.js';
import { OpenApiController } from './openapi.js';
import { ReportsController } from './reports.js';
import { ReportsService } from './reports-service.js';
import { WebhookEndpointsController } from './webhook-endpoints.js';
import { WebhookEndpointsService } from './webhook-endpoints-service.js';
import { mountUnsubscribe } from './unsubscribe.js';
import { ReviewService } from './review-service.js';
import { ReviewController } from './review.js';
import { PreviewsController } from './previews.js';
import { WebhookIntake, WebhookSecretsService } from './webhook-service.js';
import { CsvService, IMPORT_BODY_LIMIT } from './csv-service.js';
import { ContactsController } from './contacts.js';
import { SuppressionsController } from './suppressions.js';
import { KnowledgeService } from './knowledge-service.js';
import { KnowledgeController } from './knowledge.js';
import { IcpService } from './icp-service.js';
import { IcpsController } from './icps.js';
import { ActivityService } from './activity-service.js';
import { ActivityController } from './activity.js';
import {
  AUTH,
  ApiError,
  CONFIG,
  ClientRateWindow,
  DB,
  ErrorFilter,
  OriginGuard,
  PasswordAttemptLimiter,
  SessionGuard,
  TokenRateLimitGuard,
} from './http.js';

export type { ApiConfig };
export type { AiTaskService } from './ai-task-service.js';
export { screen, suppressErased, type Screening } from './suppression-service.js';

const AUTH_ROUTES = new Set(['POST /api/auth/sign-in/email', 'POST /api/auth/sign-out', 'GET /api/auth/get-session']);

@Module({})
class AppModule {
  static forRoot(config: ApiConfig, db: PrismaClient, auth: Auth, credentialKey: KeyObject | null, endpoints: Endpoints): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        SetupController,
        MeController,
        AccountController,
        AccountLinksController,
        WorkspacesController,
        OwnershipController,
        DeletionController,
        ProvidersController,
        AiSettingsController,
        AiTasksController,
        SignalsController,
        AgentsController,
        SuppressionsController,
        ContactsController,
        PreviewsController,
        EligibilityController,
        EnrichmentController,
        QualificationController,
        RunnersController,
        ReviewController,
        OutreachController,
        InboxController,
        ReportsController,
        WebhookEndpointsController,
        OpenApiController,
        KnowledgeController,
        IcpsController,
        ActivityController,
        InvitationAcceptController,
      ],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: DB, useValue: db },
        { provide: AUTH, useValue: auth },
        { provide: CREDENTIAL_KEY, useValue: credentialKey },
        { provide: ENDPOINTS, useValue: endpoints },
        { provide: APP_GUARD, useClass: OriginGuard },
        { provide: APP_FILTER, useClass: ErrorFilter },
        { provide: APP_INTERCEPTOR, useClass: ReadOnlyWhileDeleting },
        SessionGuard,
        TokenRateLimitGuard,
        ProvidersService,
        AiTaskService,
        SignalsService,
        AgentsService,
        SuppressionsService,
        ActivityService,
        ContactsService,
        PreviewsService,
        EligibilityService,
        EnrichmentService,
        QualificationService,
        RunnerService,
        ReviewService,
        OutreachService,
        InboxService,
        ReportsService,
        WebhookEndpointsService,
        CsvService,
        SourceRegistryService,
        WebhookSecretsService,
        KnowledgeService,
        IcpService,
        PasswordAttemptLimiter,
      ],
    };
  }
}

async function endSession(db: PrismaClient, auth: Auth, request: Request): Promise<void> {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers), query: { disableRefresh: true } });
  if (session) await db.session.deleteMany({ where: { id: session.session.id } });
}

/** Events from one address in a minute. */
const WEBHOOKS_PER_MINUTE = 60;

/**
 * SF-16: the one route a server calls. It is mounted by itself, so it reads no cookie or session and is the only
 * state-changing route without the same-origin rule: the signature takes their place.
 */
function mountWebhook(server: express.Express, db: PrismaClient, config: ApiConfig): void {
  const intake = new WebhookIntake(db, config);
  const window = new ClientRateWindow(WEBHOOKS_PER_MINUTE);
  // The signature is over the bytes as sent, so they are kept raw and nothing is decompressed.
  const rawBody = express.raw({ type: () => true, limit: '64kb', inflate: false });
  const fail = (response: Response, error: unknown) => {
    if (error instanceof ApiError) return void response.status(error.getStatus()).json(error.getResponse());
    // Neither the request nor the error's message is logged: either could carry what was sent.
    console.error(`Webhook failed: ${error instanceof Error ? error.name : 'unknown error'}`);
    if (isBusy(error)) return void response.status(503).set('Retry-After', '2').json({ error: { code: 'busy', message: 'The server is busy; try again shortly' } });
    response.status(500).json({ error: { code: 'internal', message: 'Internal error' } });
  };
  server.post('/api/v1/workspaces/:id/webhooks/signals/:sourceId', (request, response) => {
    try {
      if (config.authRateLimit !== false) window.take(request);
    } catch (error) {
      return fail(response, error);
    }
    rawBody(request, response, (failed?: unknown) => {
      if (failed) return void response.status((failed as { status?: number }).status ?? 400).json({ error: { code: 'request_error', message: 'Request failed' } });
      const { id, sourceId } = request.params as { id: string; sourceId: string };
      const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      intake.receive(id, sourceId, request.headers, body).then(
        () => void response.status(202).json({ status: 'accepted' }),
        (error: unknown) => fail(response, error),
      );
    });
  });
}

export async function createApp(config: ApiConfig) {
  if (config.suppressionKey !== undefined && config.suppressionKey.length < 32) throw new Error('SUPPRESSION_HASH_KEY must be at least 32 characters');
  if (config.webhookKey !== undefined && config.webhookKey.length < 32) throw new Error('WEBHOOK_SIGNING_KEY must be at least 32 characters');
  const credentialKey = config.credentialPublicKey ? loadCredentialPublicKey(config.credentialPublicKey) : null;
  const endpoints: Endpoints = config.aiEndpointsFile ? parseEndpoints(await readFile(config.aiEndpointsFile, 'utf8')) : new Map();
  const db = createClient(config.databaseUrl);
  await assertRuntimeRole(db);
  const auth = createAuth(db, { secret: config.secret, appUrl: config.appUrl, rateLimit: config.authRateLimit });

  const server = express();
  server.disable('x-powered-by');
  const clientIp = createClientIpResolver(config.trustedProxies ?? []);
  // Always overwritten, so a client cannot supply this header itself.
  server.use((request, _response, next) => {
    request.headers[CLIENT_IP_HEADER] = clientIp(request.socket.remoteAddress, request.headers['x-forwarded-for']);
    next();
  });
  // R-39: nothing but the health checks while the database looks restored, sign-in and webhooks included.
  let marker: Redis | undefined;
  if (config.restoreGuard) {
    marker = new Redis(config.restoreGuard.valkeyUrl, { maxRetriesPerRequest: 1, connectTimeout: 2000 });
    marker.on('error', () => {});
    const client = marker;
    const held = restoreGuard(db, { get: () => client.get(MARKER_KEY), set: (value) => client.set(MARKER_KEY, value) }, config.restoreGuard.everyMs);
    server.use((request, response, next) => {
      if (request.path.toLowerCase().startsWith('/api/v1/health/')) return next();
      void held().then((is) => {
        if (!is) return next();
        response.status(503).json({ error: { code: 'restore_hold', message: 'This installation was restored, or cannot show that it was not. An operator has to reconcile it' } });
      }, next);
    });
  }
  // Better Auth reads the raw body, so it is mounted before any body parser.
  const authHandler = toNodeHandler(auth);
  server.all('/api/auth/{*path}', (request, response) => {
    if (!AUTH_ROUTES.has(`${request.method} ${request.path}`)) {
      response.status(404).json({ error: { code: 'not_found', message: 'Not found' } });
      return;
    }
    // Same rule as the rest of the API, independent of the library's environment-dependent checks.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && request.headers.origin !== config.appUrl) {
      response.status(403).json({ error: { code: 'bad_origin', message: 'Request origin is not allowed' } });
      return;
    }
    const handle = () => asAuthenticationAttempt(db, () => authHandler(request, response));
    if (request.path !== '/api/auth/sign-out') return handle();
    return endSession(db, auth, request).then(handle, (error: unknown) => {
      console.error(`Sign-out failed: ${error instanceof Error ? error.name : 'unknown error'}`);
      response.status(503).json({ error: { code: 'sign_out_failed', message: 'Sign-out failed; you are still signed in. Try again' } });
    });
  });

  mountWebhook(server, db, config);
  mountUnsubscribe(server, db);
  mountRunnerRoutes(server, new RunnerService(db));

  // Only a CSV import may be large, and it is read only for a signed-in request from the app's own origin. The role
  // is checked by the route.
  const importBody = express.json({ limit: IMPORT_BODY_LIMIT });
  server.post('/api/v1/workspaces/:id/contacts/import', (request, response, next) => {
    const refuse = (status: number, code: string, message: string) => void response.status(status).json({ error: { code, message } });
    if (request.headers.origin !== config.appUrl) return refuse(403, 'bad_origin', 'Request origin is not allowed');
    auth.api.getSession({ headers: fromNodeHeaders(request.headers) }).then((session) => {
      if (!session) return refuse(401, 'unauthenticated', 'Sign in required');
      // The parser's error carries the body, so it is not passed on.
      importBody(request, response, (error?: unknown) => (error ? refuse((error as { status?: number }).status ?? 400, 'request_error', 'Request failed') : next()));
    }, next);
  });

  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.forRoot(config, db, auth, credentialKey, endpoints),
    new ExpressAdapter(server),
    { bodyParser: false, logger: ['error', 'warn'] },
  );
  app.useBodyParser('json', { limit: '64kb' });
  await app.listen(config.port, config.host);

  return {
    aiTasks: app.get(AiTaskService),
    url: await app.getUrl(),
    db,
    auth,
    async close() {
      await app.close();
      marker?.disconnect();
      await db.$disconnect();
    },
  };
}
