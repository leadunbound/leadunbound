import { syncInbox } from './inbox.js';
import { secureServer, sink, systemSmtp, testServer, type CampaignMailConfig, type DemoMailbox, type MailServer, type SystemMailConfig, type SystemSend, type Transport } from './mail.js';
import { sendSystemMail } from './system-mail.js';
import { deliverDemo, deliverReply } from './outreach.js';

export { campaignMailConfig, secureServer, systemMailConfig, systemSmtp, testServer, type CampaignMailConfig } from './mail.js';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { DEFAULT_TIMEOUT_MS, parseEndpoints, type Endpoints } from '@osp/ai-gateway';
import { assertRuntimeRole, createClient, MARKER_KEY, restoreGuard, withContext } from '@osp/database';
import { AI_QUEUE, COMPANY_FETCH_JOB, DEMO_JOB_TYPE, DEMO_QUEUE, RSS_FETCH_JOB, RSS_LIVE_ENABLED, TED_FETCH_JOB, WEBSITE_FETCH_JOB, aiQueueMessageSchema, queueMessageSchema, type AiQueueMessage, type QueueMessage } from '@osp/shared';
import { loadCredentialPrivateKey } from '@osp/shared/credential-envelope';
import { createAiExecutor } from './ai-executor.js';
import { fetchCompany } from './company-fetch.js';
import { fetchRss, type RssTestServer } from './rss-fetch.js';
import { fetchTed, type TedJobInput, type TedTestServer } from './ted-fetch.js';
import { deliverWebhooks, type WebhookTestReceiver } from './webhook-send.js';
import { fetchWebsite, type WebTestServer } from './website-fetch.js';

export interface WorkerConfig {
  /** Test seam: replaces sending. */
  demoMailbox?: DemoMailbox;
  /** The operator's local test mailbox (P06). Without one, nothing is sent or received outside the process. */
  mail?: MailServer;
  /** R-39: hold while the database looks restored. The server's entry point always sets it. */
  restoreGuard?: { everyMs?: number };
  /** The operator's campaign mailbox over TLS, when switched on. Never together with the test mailbox. */
  campaignMail?: CampaignMailConfig;
  /** Test seam: replaces the whole mailbox. */
  transport?: Transport;
  syncMs?: number;
  /** P06: the operator's switch for signed outgoing webhooks. */
  outboundWebhooks?: boolean;
  /** Test seam: a local receiver. It also switches delivery on. */
  webhookTest?: WebhookTestReceiver;
  /** The operator's SMTP server for account mail, when switched on. Campaigns never use it. */
  systemMail?: SystemMailConfig;
  /** Where the links in account mail point. Without it no account mail is sent. */
  appUrl?: string;
  databaseUrl: string;
  valkeyUrl: string;
  queueName?: string;
  pollMs?: number;
  healthPort?: number;
  aiQueueName?: string;
  /** Base64 PKCS#8. Without it no task that needs a stored key can run. */
  credentialPrivateKey?: string;
  /** Operator-only file of approved endpoints (AI_PROVIDERS.md). */
  endpointsFile?: string;
  aiTimeoutMs?: number;
  heartbeatMs?: number;
  purgeMs?: number;
  /** Server setting `TED_LIVE_ENABLED`: live TED requests. Off when absent. */
  tedLive?: boolean;
  /** Tests only: a fake TED. Without it no TED request is made while `tedLive` is off. */
  ted?: TedTestServer;
  /** Tests only: how to reach a fake feed. Without it no feed is requested while RSS_LIVE_ENABLED is false. */
  rss?: RssTestServer;
  /** Server setting `ENRICHMENT_LIVE_ENABLED`: live website requests. Off when absent. */
  websiteLive?: boolean;
  /** Tests only: how to reach a fake website. Without it no website is requested while `websiteLive` is off. */
  web?: WebTestServer;
}

const PURGE_BATCH = 500;

function connectionOptions(valkeyUrl: string): ConnectionOptions {
  const url = new URL(valkeyUrl);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: Number(url.pathname.slice(1) || 0),
  };
}

export async function startWorker(config: WorkerConfig) {
  const privateKey = config.credentialPrivateKey ? loadCredentialPrivateKey(config.credentialPrivateKey) : null;
  const endpoints: Endpoints = config.endpointsFile ? parseEndpoints(await readFile(config.endpointsFile, 'utf8')) : new Map();
  const db = createClient(config.databaseUrl);
  await assertRuntimeRole(db);
  const queueName = config.queueName ?? DEMO_QUEUE;
  const connection = connectionOptions(config.valkeyUrl);
  if (config.mail && config.campaignMail) throw new Error('Configure the test mailbox or the campaign mailbox, not both');
  const transport = config.transport ?? (config.campaignMail ? secureServer(config.campaignMail) : config.mail ? testServer(config.mail) : sink);
  const mailbox = config.demoMailbox ?? transport.send;
  const inboxRead = () => syncInbox(db, transport).then(() => true, () => false);
  const probe = new Redis(config.valkeyUrl, { maxRetriesPerRequest: 1, connectTimeout: 2000 });
  probe.on('error', () => {});
  const held = config.restoreGuard
    ? restoreGuard(db, { get: () => probe.get(MARKER_KEY), set: (value) => probe.set(MARKER_KEY, value) }, config.restoreGuard.everyMs)
    : async () => false;
  let stopped = false;
  /** A queued job waits for the hold to end rather than being lost. */
  const released = async () => {
    while (await held()) {
      if (stopped) throw new Error('Stopped while held after a restore');
      await new Promise((done) => setTimeout(done, config.pollMs ?? 500));
    }
  };
  const queue = new Queue<QueueMessage>(queueName, { connection });
  queue.on('error', () => console.error('Queue connection error'));

  async function process(message: unknown, lastAttempt: boolean): Promise<void> {
    const { jobId, workspaceId } = queueMessageSchema.parse(message);
    await released();
    const context = { workspaceId };
    // RLS hides the row unless the message's workspace really owns the job.
    const claimed = await withContext(db, context, (tx) =>
      tx.job.updateMany({
        where: { id: jobId, status: { in: ['queued', 'running'] } },
        data: { status: 'running', attempts: { increment: 1 } },
      }),
    );
    if (claimed.count !== 1) return;
    const claimedJob = await withContext(db, context, (tx) => tx.job.findUniqueOrThrow({ where: { id: jobId }, select: { type: true, input: true, agentRunId: true } }));
    const [deletion] = await db.$queryRaw<{ pending: boolean }[]>`SELECT workspace_deletion_pending(${workspaceId}::uuid) AS pending`;
    if (deletion?.pending) {
      await withContext(db, context, (tx) => tx.job.updateMany({ where: { id: jobId }, data: { status: 'failed', error: 'The workspace is being deleted' } }));
      return;
    }
    // Records its own outcome; an outbound request is not repeated by the queue.
    // The mailbox is read first, so a reply or bounce that has arrived stops this message.
    if (claimedJob.type === 'outreach.demo') return deliverDemo(db, workspaceId, jobId, mailbox, await inboxRead());
    if (claimedJob.type === 'outreach.reply') return deliverReply(db, workspaceId, jobId, mailbox, await inboxRead());
    if (claimedJob.type === TED_FETCH_JOB) return fetchTed(db, workspaceId, jobId, claimedJob.input as unknown as TedJobInput, claimedJob.agentRunId, { live: config.tedLive, testServer: config.ted });
    if (claimedJob.type === RSS_FETCH_JOB) return fetchRss(db, workspaceId, jobId, claimedJob.input as unknown as { sourceId: string }, claimedJob.agentRunId, config.rss);
    if (claimedJob.type === WEBSITE_FETCH_JOB) return fetchWebsite(db, workspaceId, jobId, claimedJob.input as unknown as { url: string }, { live: config.websiteLive, testServer: config.web });
    if (claimedJob.type === COMPANY_FETCH_JOB) return fetchCompany(db, workspaceId, jobId, claimedJob.input as unknown as { url: string }, { live: config.websiteLive, testServer: config.web });
    try {
      await withContext(db, context, async (tx) => {
        const job = await tx.job.findUniqueOrThrow({ where: { id: jobId } });
        if (job.type !== DEMO_JOB_TYPE) throw new Error('Unknown job type');
        const memberCount = await tx.membership.count();
        await tx.job.updateMany({
          where: { id: jobId, status: 'running' },
          data: { status: 'succeeded', result: { demo: true, memberCount }, error: null },
        });
      });
    } catch (error) {
      await withContext(db, context, (tx) =>
        tx.job.updateMany({
          where: { id: jobId },
          data: { status: lastAttempt ? 'failed' : 'queued', error: 'Job handler failed' },
        }),
      );
      throw error;
    }
  }

  const consumer = new Worker<QueueMessage>(
    queueName,
    (job) => process(job.data, job.attemptsMade + 1 >= (job.opts.attempts ?? 1)),
    { connection, concurrency: 5 },
  );
  consumer.on('error', () => console.error('Worker connection error'));

  const aiQueueName = config.aiQueueName ?? AI_QUEUE;
  const aiQueue = new Queue<AiQueueMessage>(aiQueueName, { connection });
  aiQueue.on('error', () => console.error('AI queue connection error'));
  const executeAiTask = createAiExecutor({
    db,
    privateKey,
    endpoints,
    timeoutMs: config.aiTimeoutMs ?? DEFAULT_TIMEOUT_MS,
    heartbeatMs: config.heartbeatMs ?? 1_000,
  });
  const aiConsumer = new Worker<AiQueueMessage>(
    aiQueueName,
    async (job) => {
      const { taskId, workspaceId } = aiQueueMessageSchema.parse(job.data);
      await released();
      await executeAiTask(taskId, workspaceId);
    },
    { connection, concurrency: 5 },
  );
  aiConsumer.on('error', () => console.error('AI worker connection error'));
  // The task's lease lapses and expiry marks it failed; nothing is retried against a provider.
  aiConsumer.on('failed', (job) => console.error(`AI task ${job?.id ?? 'unknown'}: execution failed`));

  /**
   * The row stays until the database hands the task out, so a task held back by the concurrency
   * limit is published again. Finished queue entries are removed so the same id can be reused.
   */
  async function dispatchAiTasks(): Promise<void> {
    const due = await db.aiTaskOutbox.findMany({ where: { nextAt: { lte: new Date() } }, take: 50, orderBy: { nextAt: 'asc' } });
    for (const { taskId, workspaceId } of due) {
      await aiQueue.add('task', { taskId, workspaceId }, { jobId: taskId, removeOnComplete: true, removeOnFail: true });
    }
  }

  /** Expiry. The database decides what has expired; this only asks it to run. */
  async function purge(): Promise<void> {
    await db.$queryRaw`SELECT runner_sweep(${PURGE_BATCH}::int)`;
    await db.$queryRaw`SELECT ai_purge_expired(${PURGE_BATCH}::int)`;
    await db.$queryRaw`SELECT signal_purge_expired(${PURGE_BATCH}::int)`;
    await db.$queryRaw`SELECT webhook_purge_expired(${PURGE_BATCH}::int)`;
    await db.$queryRaw`SELECT knowledge_purge_expired(${PURGE_BATCH}::int)`;
    await db.$queryRaw`SELECT contact_purge_expired(${PURGE_BATCH}::int)`;
    await db.$queryRaw`SELECT records_purge_expired(${PURGE_BATCH}::int)`;
    await db.$queryRaw`SELECT workspace_purge_due(${PURGE_BATCH}::int)`;
  }

  /** The source kinds this worker may request: a disabled one is not scheduled. */
  const fetchableKinds = [...(config.ted || config.tedLive ? ['ted'] : []), ...(config.rss || RSS_LIVE_ENABLED ? ['rss'] : [])];

  /** Agent runs: the database ends what has finished or overrun, and queues what is due. */
  async function schedule(): Promise<void> {
    await db.$queryRaw`SELECT outreach_schedule()`;
    await db.$queryRaw`SELECT agent_settle_runs()`;
    await db.$queryRaw`SELECT agent_enqueue_due(20, ${fetchableKinds}::text[])`;
  }

  /** Publishes committed outbox rows. The job id dedupes a republish after a crash. */
  async function dispatch(): Promise<number> {
    const pending = await db.jobOutbox.findMany({ take: 50, orderBy: { createdAt: 'asc' } });
    for (const { jobId, workspaceId } of pending) {
      await queue.add(
        'job',
        { jobId, workspaceId },
        { jobId, attempts: 3, backoff: { type: 'exponential', delay: 500 }, removeOnComplete: 1000, removeOnFail: 1000 },
      );
      await db.jobOutbox.deleteMany({ where: { jobId } });
    }
    return pending.length;
  }

  let timer: NodeJS.Timeout | undefined;
  let running: Promise<unknown> = Promise.resolve();
  let purgeAt = 0;
  const maintain = async () => {
    if (Date.now() < purgeAt) return;
    purgeAt = Date.now() + (config.purgeMs ?? 60_000);
    await purge();
  };
  let syncAt = 0;
  const receive = async () => {
    if (Date.now() < syncAt) return;
    syncAt = Date.now() + (config.syncMs ?? 5_000);
    if (!(await inboxRead())) console.error('Mailbox cannot be read; will retry');
  };
  // The operator's own server if switched on, otherwise the test mailbox. With neither, what was queued expires.
  const testMail = config.demoMailbox || config.transport || config.mail;
  const accountSend: SystemSend | undefined = config.systemMail
    ? systemSmtp(config.systemMail)
    : testMail ? async ({ to, subject, body, id }) => mailbox({ from: 'no-reply@example.test', to, subject, body, headers: {}, idempotencyKey: id }) : undefined;
  let mailing: Promise<void> | undefined;
  // A slow mail server does not hold up jobs: this runs beside the loop, one round at a time.
  const accountMail = () => {
    if (!accountSend || !config.appUrl) return;
    mailing ??= sendSystemMail(db, accountSend, config.appUrl)
      .catch(() => console.error('Account mail could not be sent; will retry'))
      .finally(() => { mailing = undefined; });
  };
  let posting: Promise<void> | undefined;
  // A slow receiver does not hold up jobs: a delivery round runs beside the loop, one at a time.
  const notify = () => {
    if (!privateKey || (!config.outboundWebhooks && !config.webhookTest)) return;
    posting ??= deliverWebhooks(db, privateKey, config.webhookTest)
      .catch(() => console.error('Webhook delivery failed; will retry'))
      .finally(() => { posting = undefined; });
  };
  // While held nothing is sent, received, scheduled or deleted.
  const round = async () => {
    if (await held()) return;
    notify();
    accountMail();
    await Promise.all([dispatch(), dispatchAiTasks(), maintain(), schedule(), receive()]);
  };
  const loop = () => {
    running = round()
      .catch(() => console.error('Outbox dispatch failed; will retry'))
      .finally(() => {
        if (!stopped) timer = setTimeout(loop, config.pollMs ?? 500);
      });
  };
  loop();

  const health = config.healthPort
    ? createServer((_request, response) => {
        Promise.all([db.$queryRaw`SELECT 1`, probe.ping()])
          .then(() => response.writeHead(200).end('ok'))
          .catch(() => response.writeHead(503).end('unavailable'));
      }).listen(config.healthPort, '127.0.0.1')
    : undefined;

  return {
    db,
    queue,
    aiQueue,
    process,
    purge,
    async close() {
      stopped = true;
      clearTimeout(timer);
      await running;
      await posting;
      await mailing;
      health?.close();
      probe.disconnect();
      await consumer.close();
      await aiConsumer.close();
      await queue.close();
      await aiQueue.close();
      await db.$disconnect();
    },
  };
}
