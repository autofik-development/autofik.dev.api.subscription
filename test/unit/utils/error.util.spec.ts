import { errorMessage, errorStack } from '../../../src/utils/error.util';

describe('error.util', () => {
  describe('errorMessage', () => {
    it('extracts message from Error instances', () => {
      expect(errorMessage(new Error('boom'))).toBe('boom');
    });

    it('returns string values directly', () => {
      expect(errorMessage('plain failure')).toBe('plain failure');
    });

    it('serializes non-Error values to JSON', () => {
      expect(errorMessage({ code: 42, detail: 'bad' })).toBe(
        '{"code":42,"detail":"bad"}',
      );
      expect(errorMessage(null)).toBe('null');
    });
  });

  describe('errorStack', () => {
    it('returns stack for Error instances and undefined otherwise', () => {
      const err = new Error('trace me');
      expect(errorStack(err)).toBe(err.stack);
      expect(errorStack('not an error')).toBeUndefined();
      expect(errorStack({ message: 'fake' })).toBeUndefined();
    });
  });
});
