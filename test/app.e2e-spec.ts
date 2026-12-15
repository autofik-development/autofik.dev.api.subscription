import { createE2eApp, type E2eContext } from './e2e/support/e2e-app';

interface ErrorEnvelope {
  status: string;
  message: string;
  code: string;
  data: null;
}

interface SwaggerDocumentBody {
  info: { title: string; version: string };
  paths: Record<string, unknown>;
}

describe('Subscription API Application (e2e)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('GET /health returns service health envelope', async () => {
    const res = await ctx.http().get('/health').expect(200);
    expect(res.body).toEqual({
      status: 'success',
      message: 'Health check successful',
      code: 'HEALTH_CHECK_SUCCESS',
      data: { status: 'ok' },
    });
  });

  it('GET /api-docs-json serves the OpenAPI specification with expected endpoints', async () => {
    const res = await ctx.http().get('/api-docs-json').expect(200);
    const doc = res.body as SwaggerDocumentBody;

    expect(doc.info.title).toBe('Autofik Subscription API');
    expect(doc.info.version).toBe('1.0');
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/plans',
        '/plans/{planId}',
        '/subscriptions',
        '/subscriptions/{subscriptionId}/plan',
        '/subscriptions/me',
        '/subscriptions/{subscriptionId}/payment',
        '/subscriptions/payments/{paymentId}',
        '/admin/subscriptions',
        '/admin/subscriptions/{subscriptionId}',
        '/admin/subscriptions/{subscriptionId}/approve',
        '/admin/subscriptions/{subscriptionId}/reject',
        '/transactions/{transactionId}',
        '/health',
      ]),
    );
  });

  it('formats unknown routes and malformed JSON payloads through GlobalExceptionFilter', async () => {
    const notFound = await ctx.http().get('/non-existent-route').expect(404);
    expect((notFound.body as ErrorEnvelope).status).toBe('error');
    expect((notFound.body as ErrorEnvelope).code).toBe('NOT_FOUND');
    expect((notFound.body as ErrorEnvelope).data).toBeNull();

    const badJson = await ctx
      .http()
      .post('/subscriptions')
      .set('Content-Type', 'application/json')
      .set(
        'user-context',
        JSON.stringify({
          user: {
            uuid: '11111111-1111-4111-8111-111111111111',
            role: 'MECHANIC',
            otpVerify: true,
            profileVerify: false,
            TokenStatus: 'success',
            isLogout: false,
          },
        }),
      )
      .send('{"planId": broken')
      .expect(400);

    expect((badJson.body as ErrorEnvelope).status).toBe('error');
    expect((badJson.body as ErrorEnvelope).code).toBe('BAD_REQUEST');
    expect((badJson.body as ErrorEnvelope).data).toBeNull();
  });
});
