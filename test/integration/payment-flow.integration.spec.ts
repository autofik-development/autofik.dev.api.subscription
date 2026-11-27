import {
  INTEGRATION_USERS,
  VALID_JPEG_BYTES,
  VALID_PDF_BYTES,
  VALID_PNG_BYTES,
  createIntegrationApp,
  userHeaders,
  type IntegrationContext,
} from './support/test-app';

interface Envelope<T> {
  status: string;
  message: string;
  code: string;
  data: T;
}

describe('Payment submission, validation, retrieval, and timeout integration', () => {
  let ctx: IntegrationContext;

  beforeAll(async () => {
    ctx = await createIntegrationApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(() => {
    ctx.reset();
  });

  const createDraft = async (
    user: { uuid: string; role: string } = INTEGRATION_USERS.mechanicA,
  ) => {
    const res = await ctx
      .http()
      .post('/subscriptions')
      .set(userHeaders(user))
      .send({ planId: 'plan_mech_pro' })
      .expect(201);
    return (res.body as Envelope<{ id: string; transactionId: string }>).data;
  };

  it('accepts valid JPEG, PNG, and PDF uploads, uploads to S3, emits RabbitMQ events, and notifies Telegram', async () => {
    for (const [label, bytes, ext, mime] of [
      ['jpeg', VALID_JPEG_BYTES, 'jpg', 'image/jpeg'],
      ['png', VALID_PNG_BYTES, 'png', 'image/png'],
      ['pdf', VALID_PDF_BYTES, 'pdf', 'application/pdf'],
    ] as const) {
      ctx.reset();
      const { id: subId, transactionId } = await createDraft();

      const res = await ctx
        .http()
        .post(`/subscriptions/${subId}/payment`)
        .set(userHeaders(INTEGRATION_USERS.mechanicA))
        .attach('receipt', bytes, {
          filename: `upload-${label}.${ext}`,
          contentType: 'application/octet-stream',
        })
        .expect(201);

      const body = res.body as Envelope<{
        subscription: { id: string; status: string; state: string };
        payment: {
          id: string;
          status: string;
          receiptKey: string;
          receiptUrl: string;
          amount: number;
        };
      }>;

      expect(body.code).toBe('SUBSCRIPTION_PAYMENT_SUBMIT_SUCCESS');
      expect(body.data.subscription).toMatchObject({
        id: subId,
        status: 'PENDING',
        state: 'PAYMENT_PENDING_APPROVAL',
      });
      expect(body.data.payment).toMatchObject({
        status: 'PENDING',
        amount: 99,
      });

      expect(ctx.s3.uploads).toHaveLength(1);
      expect(ctx.s3.uploads[0].mimetype).toBe(mime);
      expect(ctx.s3.uploads[0].originalname).toBe(`receipt.${ext}`);

      expect(ctx.rabbit.ofType('payment.approval.requested')).toHaveLength(1);
      expect(ctx.rabbit.ofType('subscription.pending_approval')).toHaveLength(
        1,
      );
      expect(ctx.telegram.notices).toHaveLength(1);

      const txRes = await ctx
        .http()
        .get(`/transactions/${transactionId}`)
        .set(userHeaders(INTEGRATION_USERS.mechanicA))
        .expect(200);
      expect((txRes.body as Envelope<{ status: string }>).data.status).toBe(
        'PENDING',
      );
    }
  });

  it('rejects malicious/invalid receipt bytes before touching S3 or transitioning status', async () => {
    const { id: subId } = await createDraft();

    await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(userHeaders(INTEGRATION_USERS.mechanicA))
      .attach(
        'receipt',
        Buffer.from('<html><script>alert(1)</script></html>'),
        {
          filename: 'fake.jpg',
          contentType: 'image/jpeg',
        },
      )
      .expect(400);

    await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(userHeaders(INTEGRATION_USERS.mechanicA))
      .field('receiptUrl', 'https://evil.example/steal.jpg')
      .expect(400);

    expect(ctx.s3.uploads).toHaveLength(0);
    const subDoc = [...ctx.subs.docs.values()][0];
    expect(subDoc.status).toBe('DRAFT');
  });

  it('accepts trusted S3_FILE_URL receipt reference and rejects S3 failures by rolling back to DRAFT', async () => {
    const { id: subId } = await createDraft();
    const trustedUrl = `${String(process.env.S3_FILE_URL)}/payment-receipts/2026-11-28/preuploaded.jpg`;

    // S3 failure rollback test on file upload
    ctx.s3.failNextUploadError = new Error('S3 outage');
    await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(userHeaders(INTEGRATION_USERS.mechanicA))
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      })
      .expect(500);

    expect([...ctx.subs.docs.values()][0].status).toBe('DRAFT');

    // Retry with trusted URL succeeds
    await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(userHeaders(INTEGRATION_USERS.mechanicA))
      .field('receiptUrl', trustedUrl)
      .expect(201);

    expect([...ctx.subs.docs.values()][0].status).toBe('PENDING');
  });

  it('GET /subscriptions/payments/:paymentId enforces ownership and enriches plan metadata', async () => {
    const { id: subId } = await createDraft();
    const paid = await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(userHeaders(INTEGRATION_USERS.mechanicA))
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);

    const paymentId = (paid.body as Envelope<{ payment: { id: string } }>).data
      .payment.id;

    const ownerRes = await ctx
      .http()
      .get(`/subscriptions/payments/${paymentId}`)
      .set(userHeaders(INTEGRATION_USERS.mechanicA))
      .expect(200);
    expect(
      (ownerRes.body as Envelope<{ id: string; planName: string }>).data,
    ).toMatchObject({
      id: paymentId,
      planName: 'Mechanic Pro',
    });

    await ctx
      .http()
      .get(`/subscriptions/payments/${paymentId}`)
      .set(userHeaders(INTEGRATION_USERS.mechanicB))
      .expect(403);
  });

  it('handles payment.approval.requested queue updates and expires overdue pending payments', async () => {
    const { id: subId, transactionId } = await createDraft();
    const paid = await ctx
      .http()
      .post(`/subscriptions/${subId}/payment`)
      .set(userHeaders(INTEGRATION_USERS.mechanicA))
      .attach('receipt', VALID_JPEG_BYTES, {
        filename: 'r.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);
    const paymentId = (paid.body as Envelope<{ payment: { id: string } }>).data
      .payment.id;

    const pastDeadline = new Date(Date.now() - 60_000).toISOString();
    const outcome = await ctx.rabbit.deliver(
      'payment.approval.requested.queue',
      {
        eventType: 'payment.approval.requested',
        paymentId,
        subscriptionId: subId,
        deadline: pastDeadline,
      },
    );
    expect(outcome).toBe('acked');

    await (
      ctx.paymentService as unknown as { checkTimeouts: () => Promise<void> }
    ).checkTimeouts();

    expect([...ctx.subs.docs.values()][0].status).toBe('EXPIRED');
    expect([...ctx.payments.docs.values()][0]).toMatchObject({
      status: 'FAILED',
      billingState: 'TIMEOUT',
    });
    const txDoc = ctx.transactions.docs.get(transactionId);
    expect(txDoc?.status).toBe('FAILED');
    expect(ctx.rabbit.ofType('payment.approval.timeout')).toHaveLength(1);
    expect(ctx.rabbit.ofType('subscription.expired')).toHaveLength(1);
  });
});
