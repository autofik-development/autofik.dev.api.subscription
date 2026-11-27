import type * as otelApi from '@opentelemetry/api';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';

const endMock = jest.fn();
const recordExceptionMock = jest.fn();
const setStatusMock = jest.fn();
const startActiveSpanMock = jest.fn(
  (
    _name: string,
    _opts: unknown,
    cb: (span: {
      end: typeof endMock;
      recordException: typeof recordExceptionMock;
      setStatus: typeof setStatusMock;
    }) => Promise<unknown>,
  ) =>
    cb({
      end: endMock,
      recordException: recordExceptionMock,
      setStatus: setStatusMock,
    }),
);

jest.mock('@opentelemetry/api', () => {
  const actual = jest.requireActual<typeof otelApi>('@opentelemetry/api');
  return {
    ...actual,
    trace: {
      getTracer: () => ({
        startActiveSpan: startActiveSpanMock,
      }),
    },
  };
});

import { withSpan } from '../../../src/graphql/plugin/span-tracing';

describe('withSpan', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('starts a span, returns callback result, and always ends the span', async () => {
    const result = await withSpan('test.op', () => Promise.resolve('ok'), {
      kind: SpanKind.CONSUMER,
      attributes: { key: 'val' },
    });

    expect(result).toBe('ok');
    expect(startActiveSpanMock).toHaveBeenCalledWith(
      'test.op',
      { kind: SpanKind.CONSUMER, attributes: { key: 'val' } },
      expect.any(Function),
    );
    expect(recordExceptionMock).not.toHaveBeenCalled();
    expect(endMock).toHaveBeenCalledTimes(1);
  });

  it('records exception, sets ERROR status, ends span, and rethrows errors', async () => {
    const boom = new Error('span failure');

    await expect(
      withSpan('failing.op', () => Promise.reject(boom)),
    ).rejects.toThrow(boom);

    expect(recordExceptionMock).toHaveBeenCalledWith(boom);
    expect(setStatusMock).toHaveBeenCalledWith({
      code: SpanStatusCode.ERROR,
      message: 'span failure',
    });
    expect(endMock).toHaveBeenCalledTimes(1);
  });
});
